type Files={manifest:string;css:string};
export async function unpackTheme(_bytes:Uint8Array):Promise<Files>{throw Error('Android required');}
export async function pickTheme():Promise<Files|null>{throw Error('Android required');}
