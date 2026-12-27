// As much of the DOM as the popup uses. Text stays text: an element never parses it.
class Element {
  children=[];
  attributes={};
  classList={toggle(){}};
  hidden=false;
  value='';
  constructor(tag) { this.tag=tag; }
  get textContent() { return this.children.map(c=>typeof c==='string'?c:c.textContent).join(''); }
  set textContent(text) { this.replaceChildren(String(text)); }
  append(...all) { this.children.push(...all); }
  // As in a browser, removing the focused element moves the focus to the body.
  replaceChildren(...all) {
    if (this.children.some(c=>typeof c!=='string' && c.contains(document.activeElement))) document.activeElement=document.body;
    this.children=all;
  }
  contains(other) { return this===other || this.children.some(c=>typeof c!=='string' && c.contains(other)); }
  setAttribute(name,value) { this.attributes[name]=String(value); }
  focus() { if (!this.disabled) document.activeElement=this; }
  // all lists the elements below this one that have the tag.
  all(tag) { return this.children.flatMap(c=>typeof c==='string'?[]:[...(c.tag===tag?[c]:[]),...c.all(tag)]); }
}
export function dom() {
  const elements={}, body=new Element('body');
  globalThis.Option=class extends Element { constructor(text) { super('option');this.textContent=this.value=text; } };
  globalThis.document={body,activeElement:body,getElementById:id=>elements[id]??=new Element('?'),createElement:tag=>new Element(tag)};
  return elements;
}
