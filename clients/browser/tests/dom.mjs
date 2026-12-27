// As much of the DOM as the popup uses. Text stays text: an element never parses it.
class Element {
  children=[];
  attributes={};
  classList={toggle(){}};
  hidden=false;
  value='';
  constructor(tag) { this.tag=tag; }
  get textContent() { return this.children.map(c=>typeof c==='string'?c:c.textContent).join(''); }
  set textContent(text) { this.children=[String(text)]; }
  append(...all) { this.children.push(...all); }
  replaceChildren(...all) { this.children=all; }
  setAttribute(name,value) { this.attributes[name]=String(value); }
  focus() { document.activeElement=this; }
  // all lists the elements below this one that have the tag.
  all(tag) { return this.children.flatMap(c=>typeof c==='string'?[]:[...(c.tag===tag?[c]:[]),...c.all(tag)]); }
}
export function dom() {
  const elements={}, body=new Element('body');
  globalThis.Option=class extends Element { constructor(text) { super('option');this.textContent=this.value=text; } };
  globalThis.document={body,activeElement:body,getElementById:id=>elements[id]??=new Element('?'),createElement:tag=>new Element(tag)};
  return elements;
}
