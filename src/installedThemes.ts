import {AuthError,object} from './auth.ts';
import type {Palette} from './theme.ts';
import {rows,requiredString,textField,type WorkspaceConnection} from './workspaces.ts';
type Colors=Partial<Palette>;
export type NativeTheme={id:string;name:string;version:string;light:Colors;dark:Colors};
export type Library={selected:string;themes:NativeTheme[]};
export const initialLibrary:Library={selected:'',themes:[]};
const themeId=/^[a-z0-9][a-z0-9-]{0,39}$/;
const tokens:Record<string,keyof Palette>={'page-canvas':'background',background:'background',foreground:'text','muted-foreground':'muted',
  surface:'surface',card:'surface',secondary:'secondary',border:'border',input:'inputBorder',primary:'primary','primary-foreground':'onPrimary',
  ring:'focus',brand:'brand','status-success':'positive'};
function rgb(r:number,g:number,b:number){return '#'+[r,g,b].map(x=>Math.round(Math.max(0,Math.min(255,x))).toString(16).padStart(2,'0')).join('');}
function color(value:string):string|undefined{
  if(/^#[\da-f]{6}$/i.test(value))return value.toLowerCase();
  if(/^#[\da-f]{3}$/i.test(value))return '#'+[...value.slice(1)].map(d=>d+d).join('').toLowerCase();
  const triple=/^rgb\(\s*(\d{1,3})[,\s]+(\d{1,3})[,\s]+(\d{1,3})\s*\)$/i.exec(value);
  if(triple)return rgb(Number(triple[1]),Number(triple[2]),Number(triple[3]));
  const lab=/^oklch\(\s*(\d*\.?\d+)(%?)\s+(\d*\.?\d+)\s+(-?\d*\.?\d+)(?:deg)?\s*\)$/i.exec(value);
  if(!lab)return;
  const light=Number(lab[1])/(lab[2]?100:1),chroma=Number(lab[3]),hue=Number(lab[4])*Math.PI/180;
  if(light>1||chroma>0.5)return;
  const a=chroma*Math.cos(hue),b=chroma*Math.sin(hue);
  const l=(light+.3963377774*a+.2158037573*b)**3,m=(light-.1055613458*a-.0638541728*b)**3,s=(light-.0894841775*a-1.291485548*b)**3;
  const gamma=(v:number)=>255*(v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055);
  return rgb(gamma(4.0767416621*l-3.3077115913*m+.2309699292*s),gamma(-1.2684380046*l+2.6097574011*m-.3413193965*s),gamma(-.0041960863*l-.7034186147*m+1.707614701*s));
}
export function importTheme(files:{manifest:string;css:string},expected?:{id:string;version:string}):NativeTheme{
  let row:Record<string,unknown>;
  try{row=object(JSON.parse(files.manifest));}catch{throw new AuthError('request');}
  const id=requiredString(row.id),name=typeof row.name==='string'?row.name.trim():textField(object(row.name)['zh-CN'])||textField(object(row.name).en);
  const version=textField(row.version);
  if(row.apiVersion!==1||!themeId.test(id)||!name||name.length>80||version.length>32||
    (expected&&(id!==expected.id||version!==expected.version)))throw new AuthError('request');
  const result:NativeTheme={id,name,version,light:{},dark:{}};
  const css=files.css.replace(/\/\*[\s\S]*?\*\//g,'');
  for(const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
    for(const selector of rule[1].split(',')){
      const mode=/^(?:html|:root)?\.theme-(light|dark)$/.exec(selector.trim())?.[1] as 'light'|'dark'|undefined;
      if(!mode)continue;
      for(const declaration of rule[2].matchAll(/(?:^|;)\s*--([\w-]+)\s*:\s*([^;]+)/g)){
        const key=Object.hasOwn(tokens,declaration[1])?tokens[declaration[1]]:undefined,val=color(declaration[2].trim());
        if(key&&val)result[mode][key]=val;
      }
    }
  }
  if(!Object.keys(result.light).length&&!Object.keys(result.dark).length)throw new AuthError('request');
  return result;
}
export function validLibrary(value:unknown):value is Library{
  const lib=value as Library|null;
  const validPalette=(p:Colors)=>!!p&&typeof p==='object'&&Object.entries(p).every(([key,v])=>Object.values(tokens).includes(key as keyof Palette)&&/^#[\da-f]{6}$/i.test(v));
  return !!lib&&Array.isArray(lib.themes)&&lib.themes.length<=24&&lib.themes.every(t=>t&&themeId.test(t.id)&&typeof t.name==='string'&&
    typeof t.version==='string'&&validPalette(t.light)&&validPalette(t.dark))&&new Set(lib.themes.map(t=>t.id)).size===lib.themes.length&&
    (lib.selected===''||lib.themes.some(t=>t.id===lib.selected));
}
function luminance(hex:string){
  const mix=[1,3,5].map(p=>parseInt(hex.slice(p,p+2),16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
  return .2126*mix[0]+.7152*mix[1]+.0722*mix[2];
}
export function isDarkBackground(hex:string){return luminance(hex)<.179;}
function readable(fg:string,bg:string){
  const a=luminance(fg),b=luminance(bg);
  if((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5)return fg;
  return isDarkBackground(bg)?'#ffffff':'#000000';
}
export function themedPalette(base:Palette,custom:Colors):Palette{
  const p={...base,...custom};
  p.text=readable(p.text,p.background);p.muted=readable(p.muted,p.background);
  p.onPrimary=readable(p.onPrimary,p.primary);p.focus=readable(p.focus,p.background);
  return p;
}
export async function themeStore(connection:WorkspaceConnection){
  const result=object(await connection.request('/api/theme-store/themes','GET'));
  return rows(result.themes).map(r=>{
    const id=requiredString(r.id),size=Number(r.size);
    if(!themeId.test(id)||!Number.isSafeInteger(size)||size<=0)throw new AuthError('protocol');
    return {id,name:requiredString(r.name),version:requiredString(r.version),author:textField(r.author),size,description:textField(r.description)};
  });
}
