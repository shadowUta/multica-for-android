package io.github.shadowuta.multica.preview.focus;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** A single, expiring browser login using the upstream CLI loopback handoff. */
final class BrowserLoginReceiver implements Closeable {
  private static final int MAX_HEADERS = 16 * 1024;
  private static final String RETURN = "<!doctype html><html lang=zh><meta charset=utf-8>"
      + "<meta name=viewport content='width=device-width,initial-scale=1'><title>返回 Multica Android</title>"
      + "<h1>已收到网页登录结果</h1><p>请返回应用查看账号核对结果。</p>"
      + "<p><a href='intent://login-complete/return#Intent;scheme=io.github.shadowuta.multica.preview;"
      + "package=io.github.shadowuta.multica.preview;end'>返回 Multica Android</a></p>"
      + "<p>也可以使用系统返回键，或从最近任务打开应用。</p></html>";
  private final ServerSocket listener;
  private final String state;
  private final long deadline;
  private volatile Socket current;
  private volatile boolean closed;

  BrowserLoginReceiver(long timeoutMillis) throws IOException {
    byte[] nonce = new byte[32];
    new SecureRandom().nextBytes(nonce);
    StringBuilder hex = new StringBuilder(64);
    for (byte b : nonce) {
      hex.append(Character.forDigit((b >>> 4) & 15, 16));
      hex.append(Character.forDigit(b & 15, 16));
    }
    state = hex.toString();
    listener = new ServerSocket();
    try {
      listener.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 4);
    } catch (IOException error) {
      listener.close();
      throw error;
    }
    deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
  }

  String loginUrl(String webOrigin) throws IOException {
    URI base = URI.create(webOrigin);
    if (!"https".equals(base.getScheme()) || base.getHost() == null || base.getRawUserInfo() != null
        || !base.getRawPath().isEmpty() || base.getRawQuery() != null || base.getRawFragment() != null) {
      throw new IllegalArgumentException("Invalid login origin");
    }
    return webOrigin + "/login?cli_callback=" + URLEncoder.encode("http://" + host() + "/callback", "UTF-8")
        + "&cli_state=" + state;
  }

  private String host() { return "127.0.0.1:" + listener.getLocalPort(); }

  /** Never retain the bearer or put request paths, headers or errors carrying them in logs. */
  String receive() throws IOException {
    try {
      while (!closed) {
        long remaining = deadline - System.nanoTime();
        if (remaining <= 0) throw new SocketTimeoutException("Sign-in expired");
        listener.setSoTimeout(timeout(remaining, 1000));
        Socket accepted;
        try { accepted = listener.accept(); }
        catch (SocketTimeoutException timeout) { continue; }
        try (Socket client = accepted) {
          current = client;
          if (closed) break;
          Request request = read(client, deadline);
          String token = callback(request);
          if (token != null && System.nanoTime() < deadline && !closed) {
            // Remove the bearer from the visible URL before rendering the return link.
            try { respond(client, "303 See Other", "Location: /complete\r\n", ""); }
            catch (IOException ignored) { /* Closing the tab after submission does not replay the callback. */ }
            current = null;
            client.close();
            showCompletion();
            if (closed) throw new IOException("Sign-in cancelled");
            return token;
          }
          respond(client, "400 Bad Request", "", "This sign-in request is no longer valid.");
        } catch (IOException | IllegalArgumentException malformed) {
          if (closed) break;
        } finally { current = null; }
      }
      throw new IOException("Sign-in cancelled");
    } finally { close(); }
  }

  private void showCompletion() {
    long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
    while (!closed && System.nanoTime() < end) {
      try {
        listener.setSoTimeout(timeout(end-System.nanoTime(), 500));
        try (Socket client = listener.accept()) {
          current = client;
          Request request = read(client, end);
          if (request.host.equals(host()) && request.target.equals("/complete")) {
            respond(client, "200 OK", "", RETURN);
            return;
          }
          respond(client, "410 Gone", "", "Sign-in completed.");
        }
      } catch (IOException | IllegalArgumentException ignored) {
        // The browser may have been closed before it followed the clean redirect.
      } finally { current = null; }
    }
  }

  private String callback(Request request) {
    if (!request.host.equals(host()) || !request.target.startsWith("/callback?")) return null;
    String[] query = request.target.substring("/callback?".length()).split("&", -1);
    Map<String,String> values = new HashMap<>();
    try {
      for (String param : query) {
        int eq = param.indexOf('=');
        if (eq <= 0) return null;
        String key = URLDecoder.decode(param.substring(0, eq), "UTF-8");
        if (!(key.equals("state") || key.equals("token")) || values.containsKey(key)) return null;
        values.put(key, URLDecoder.decode(param.substring(eq+1), "UTF-8"));
      }
    } catch (IOException | IllegalArgumentException malformed) { return null; }
    String supplied = values.get("state"), token = values.get("token");
    if (supplied == null || token == null || token.length() > 8192 || !token.matches("[!-~]+")) return null;
    return MessageDigest.isEqual(state.getBytes(StandardCharsets.US_ASCII), supplied.getBytes(StandardCharsets.UTF_8)) ? token : null;
  }

  private static final class Request {
    final String target, host;
    Request(String target, String host) { this.target = target; this.host = host; }
  }

  private static Request read(Socket client, long expires) throws IOException {
    long end = Math.min(expires, System.nanoTime()+TimeUnit.SECONDS.toNanos(2));
    BufferedInputStream input = new BufferedInputStream(client.getInputStream());
    client.setSoTimeout(timeout(end-System.nanoTime(), 1000));
    int total = 0;
    String target = null, host = null;
    while (total < MAX_HEADERS) {
      ByteArrayOutputStream line = new ByteArrayOutputStream();
      while (true) {
        if (++total > MAX_HEADERS || System.nanoTime() >= end) throw new IOException("Invalid request");
        int b = input.read();
        if (b == -1) throw new IOException("Incomplete request");
        if (b == 10) break;
        line.write(b);
      }
      String text = line.toString("US-ASCII");
      if (!text.endsWith("\r")) throw new IOException("Invalid request");
      text = text.substring(0,text.length()-1);
      if (target == null) {
        String[] first = text.split(" ",-1);
        if (first.length != 3 || !first[0].equals("GET") || !first[2].matches("HTTP/1\\.[01]")) throw new IOException("Invalid request");
        target = first[1];
      } else if (text.isEmpty()) {
        if (host == null) throw new IOException("Missing host");
        return new Request(target,host);
      } else if (text.regionMatches(true,0,"Host:",0,5)) {
        if (host != null) throw new IOException("Duplicate host");
        host = text.substring(5).trim();
      }
    }
    throw new IOException("Invalid request");
  }

  private static int timeout(long remaining, int cap) {
    return (int)Math.max(1, Math.min(cap, TimeUnit.NANOSECONDS.toMillis(remaining)));
  }

  private static void respond(Socket client,String status,String headers,String html) throws IOException {
    byte[] bytes = html.getBytes(StandardCharsets.UTF_8);
    String head = "HTTP/1.1 "+status+"\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
        + "X-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'\r\n"
        + headers+"Content-Type: text/html; charset=utf-8\r\nContent-Length: "+bytes.length+"\r\n\r\n";
    client.getOutputStream().write(head.getBytes(StandardCharsets.US_ASCII));
    client.getOutputStream().write(bytes);
    client.getOutputStream().flush();
  }

  @Override public void close() {
    closed = true;
    try { listener.close(); } catch (IOException ignored) {}
    Socket client = current;
    if (client != null) try { client.close(); } catch (IOException ignored) {}
  }
}
