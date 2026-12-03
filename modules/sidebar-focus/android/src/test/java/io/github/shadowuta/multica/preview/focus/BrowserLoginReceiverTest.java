package io.github.shadowuta.multica.preview.focus;

import static org.junit.Assert.*;
import org.junit.Test;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

public class BrowserLoginReceiverTest {
  private static String param(URI login,String key) throws Exception {
    for(String v:login.getRawQuery().split("&")){
      if(v.startsWith(key+"="))return URLDecoder.decode(v.substring(key.length()+1),"UTF-8");
    }
    throw new AssertionError(key);
  }
  private static String request(URI destination,String target,String host) throws IOException {
    try(Socket s=new Socket("127.0.0.1",destination.getPort())){
      s.setSoTimeout(2500);
      s.getOutputStream().write(("GET "+target+" HTTP/1.1\r\nHost: "+host+"\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
      ByteArrayOutputStream result=new ByteArrayOutputStream();
      byte[] bytes=new byte[1024];int n;
      while((n=s.getInputStream().read(bytes))!=-1)result.write(bytes,0,n);
      return result.toString("UTF-8");
    }
  }
  @Test public void onlyTheIssuedStateAndHostCanCompleteOnce() throws Exception {
    ExecutorService pool=Executors.newSingleThreadExecutor();
    try(BrowserLoginReceiver receiver=new BrowserLoginReceiver(10000)){
      URI login=URI.create(receiver.loginUrl("https://service.example"));
      assertEquals("/login",login.getPath());
      URI dest=URI.create(param(login,"cli_callback"));
      assertEquals("127.0.0.1",dest.getHost());
      String state=param(login,"cli_state"),host=dest.getAuthority();
      assertTrue(state.matches("[a-f0-9]{64}"));
      String callback="/callback?state="+state+"&token=synthetic%2Bcredential";
      Future<String> token=pool.submit(receiver::receive);
      assertTrue(request(dest,"/callback?state=expired&token=unused",host).startsWith("HTTP/1.1 400"));
      assertTrue(request(dest,callback,"other.example").startsWith("HTTP/1.1 400"));
      assertTrue(request(dest,callback+"&token=extra",host).startsWith("HTTP/1.1 400"));
      String bounce=request(dest,callback,host);
      assertTrue(bounce.startsWith("HTTP/1.1 303"));assertTrue(bounce.contains("Location: /complete"));
      assertFalse(bounce.contains("credential"));assertFalse(bounce.contains(state));
      assertTrue(request(dest,callback,host).startsWith("HTTP/1.1 410"));
      String page=request(dest,"/complete",host);
      assertTrue(page.contains("Cache-Control: no-store"));assertTrue(page.contains("返回 Multica Android"));
      assertFalse(page.contains("credential"));assertFalse(page.contains(state));
      assertEquals("synthetic+credential",token.get(3,TimeUnit.SECONDS));
      assertThrows(IOException.class,()->request(dest,callback,host));
    }finally{pool.shutdownNow();}
  }
  @Test public void aCancelledOrExpiredListenerCannotCompleteANewLogin() throws Exception {
    ExecutorService pool=Executors.newSingleThreadExecutor();
    try(BrowserLoginReceiver first=new BrowserLoginReceiver(10000);
        BrowserLoginReceiver second=new BrowserLoginReceiver(150)){
      URI a=URI.create(first.loginUrl("https://example.org")),b=URI.create(second.loginUrl("https://example.org"));
      assertNotEquals(param(a,"cli_state"),param(b,"cli_state"));
      assertNotEquals(param(a,"cli_callback"),param(b,"cli_callback"));
      Future<String> cancelled=pool.submit(first::receive);first.close();
      assertThrows(ExecutionException.class,()->cancelled.get(1,TimeUnit.SECONDS));
      assertThrows(SocketTimeoutException.class,second::receive);
    }finally{pool.shutdownNow();}
  }
  @Test public void initialBrowserURLIsAnHttpsOrigin() throws Exception {
    try(BrowserLoginReceiver r=new BrowserLoginReceiver(500)){
      for(String invalid:new String[]{"http://example.org","https://user@example.org","https://example.org/open","https://example.org?q=1"})
        assertThrows(IllegalArgumentException.class,()->r.loginUrl(invalid));
    }
  }
}
