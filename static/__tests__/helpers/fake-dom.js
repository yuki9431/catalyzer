// Preact の render が使う分だけの DOM のまね。描いた文字を調べるテスト用
class FakeNode {
  constructor(name) { this.nodeType = name === '#text' ? 3 : 1; this.localName = this.nodeName = name; this.childNodes = []; this.parentNode = null; this.style = { setProperty: function () {} }; this.attributes = []; }
  get firstChild() { return this.childNodes[0] || null; }
  get nextSibling() { var s = this.parentNode ? this.parentNode.childNodes : []; return s[s.indexOf(this) + 1] || null; }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode.removeChild(n);
    this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, n);
    n.parentNode = this;
    return n;
  }
  appendChild(n) { return this.insertBefore(n, null); }
  removeChild(n) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  focus() { this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
  querySelector() { return null; }
}

export function fakeDocument() {
  var doc = {
    createElement: function (n) { var e = new FakeNode(n); e.ownerDocument = doc; return e; },
    createElementNS: function (ns, n) { return doc.createElement(n); },
    createTextNode: function (t) { var n = doc.createElement('#text'); n.data = t; return n; },
    addEventListener: function () {},
    removeEventListener: function () {},
  };
  doc.body = doc.activeElement = doc.createElement('body');
  return doc;
}

// 描かれた文字を、文字ノードごとの配列で返す
export function texts(node) {
  if (node.nodeType === 3) return [String(node.data)];
  return node.childNodes.reduce(function (a, c) { return a.concat(texts(c)); }, []);
}
