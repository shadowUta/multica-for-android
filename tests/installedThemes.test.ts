import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTheme,validLibrary,isDarkBackground,themedPalette} from '../src/installedThemes.ts';
import type {Palette} from '../src/theme.ts';
const manifest=JSON.stringify({id:'ocean',version:'1.2',name:'海洋',apiVersion:1});
test('an Android theme reads only native colors, binds store identity, and preserves both modes',()=>{
  const p=importTheme({manifest,css:'.theme-light{--foreground:#123; --page-canvas:rgb(245, 244, 243)} html.theme-dark{--ring:oklch(100% 0 0);} .other{--primary:red;}'},{id:'ocean',version:'1.2'});
  assert.deepEqual(p.light,{text:'#112233',background:'#f5f4f3'});assert.deepEqual(p.dark,{focus:'#ffffff'});
  assert.equal(validLibrary({selected:p.id,themes:[p]}),true);
  assert.equal(validLibrary({selected:'missing',themes:[p]}),false);
  assert.throws(()=>importTheme({manifest,css:'.theme-light{--foreground:#fff}'},{id:'different',version:'1.2'}));
  assert.throws(()=>importTheme({manifest,css:'.other{--foreground:#fff}'}));
});
test('native theme replaces low-contrast text and button labels with a readable color',()=>{
  const base={background:'#ffffff',text:'#111111',muted:'#444444',primary:'#000000',onPrimary:'#ffffff',focus:'#111155'} as Palette;
  const p=themedPalette(base,{background:'#000000',text:'#222222',primary:'#eeeeee',onPrimary:'#eeeeee'});
  assert.equal(isDarkBackground(p.background),true);assert.equal(p.text,'#ffffff');assert.equal(p.onPrimary,'#000000');
});
