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
}

export function fakeDocument() {
  return {
    createElement: function (n) { return new FakeNode(n); },
    createElementNS: function (ns, n) { return new FakeNode(n); },
    createTextNode: function (t) { var n = new FakeNode('#text'); n.data = t; return n; },
  };
}

// 描かれた文字を、文字ノードごとの配列で返す
export function texts(node) {
  if (node.nodeType === 3) return [String(node.data)];
  return node.childNodes.reduce(function (a, c) { return a.concat(texts(c)); }, []);
}
