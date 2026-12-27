export const el = (id:string) => document.getElementById(id)!;
export function make(tag:string, className:string, ...content:(string|Node)[]) {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...content);
  return element;
}
export function action(label:string, run:()=>unknown, name?:string) {
  const button = document.createElement('button');
  button.textContent = label;
  if (name) button.setAttribute('aria-label',name);
  button.onclick = run;
  return button;
}
// Characters that hide or reorder text appear as codes, as in nowsync diff. Tabs and line endings stay.
export const shown = (text:string)=>text.replaceAll('\r\n','\n').split(/([^\P{C}\n\t]|[\p{Zl}\p{Zp}])/u).map((part,i)=>
  i % 2 ? make('i','',`<U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')}>`) : part);
