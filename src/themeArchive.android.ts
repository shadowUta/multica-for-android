import {requireNativeModule} from 'expo';
import {pickAttachment,discardAttachment} from './attachmentSelection.android';
import {AuthError} from './auth';
type Files={manifest:string;css:string};
function archives(){return requireNativeModule<{readPickedTheme(id:string):Promise<Files>;unpackTheme(bytes:Uint8Array):Promise<Files>}>('MulticaAttachmentDocuments');}
export function unpackTheme(bytes:Uint8Array){return archives().unpackTheme(bytes);}
export async function pickTheme(){
  const file=await pickAttachment();
  if(!file)return null;
  try{
    if(file.size>1024*1024||!file.name.toLowerCase().endsWith('.zip'))throw new AuthError('request');
    return await archives().readPickedTheme(file.id);
  }finally{discardAttachment(file);}
}
