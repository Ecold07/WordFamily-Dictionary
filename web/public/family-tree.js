/* Keyboard-accessible hierarchy. The network view retains all cross-links. */
(() => {
  "use strict";

  function hierarchy(family) {
    const { nodes, edges } = family.graph;
    const path = family.path || [];
    const items = new Map(nodes.map(n => [n.id, { ...n, incoming: [], outgoing: [], level: 0 }]));
    for (const edge of edges) {
      const from = items.get(edge.source);
      const to = items.get(edge.target);
      if (!from || !to || from === to) continue;
      const pos = path.indexOf(to.id);
      const active = pos > 0 && path[pos - 1] === from.id;
      const link = { from, to, active, affix: edge.affix || "" };
      from.outgoing.push(link);
      to.incoming.push(link);
    }

    // Lay out from the roots down. Prefer the documented derivation path
    // when more than one base leads to the same word. Break cycles locally.
    const rest = new Set(items.values());
    const rows = [];
    while (rest.size) {
      const ready = [...rest].filter(n => n.incoming.every(l => !rest.has(l.from)));
      if (!ready.length) ready.push([...rest].find(n => n.id === path[0]) || rest.values().next().value);
      for (const n of ready) {
        const bases = n.incoming.filter(l => !rest.has(l.from));
        n.parent = bases.find(l => l.active) || bases.sort((a, b) => b.from.level - a.from.level)[0];
        n.level = n.parent ? n.parent.from.level + 1 : 0;
        (rows[n.level] ||= []).push(n);
        rest.delete(n);
      }
    }
    for (const row of rows) {
      row.sort((a, b) => (a.parent?.from.order || 0) - (b.parent?.from.order || 0)
        || a.label.localeCompare(b.label, "en"));
      // Keep the selected branch near the centre of a row of siblings.
      const index = row.findIndex(n => n.role === "current" || path.includes(n.id));
      if (index >= 0) {
        const [focus] = row.splice(index, 1);
        row.splice(Math.floor(row.length / 2), 0, focus);
      }
      row.forEach((n, i) => { n.order = i; });
    }
    return rows;
  }

  const svgElement = (name, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };

  class FamilyTree {
    constructor(container, family, visit) {
      this.container = container;
      this.rows = hierarchy(family);
      this.nodes = this.rows.flat();
      this.visit = visit;
      this.observer = new ResizeObserver(() => this.draw());
      this.observer.observe(container);
      this.draw();
    }

    destroy() {
      this.observer.disconnect();
      this.container.removeAttribute("data-crosslinks");
    }

    button(n, showGloss) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tree-node " + n.role;
      btn.textContent = n.label;
      btn.title = n.gloss ? n.label + " · " + n.gloss : n.label;
      btn.setAttribute("aria-label", btn.title);
      if (n.role === "current") btn.setAttribute("aria-current", "true");
      if (showGloss && n.gloss) {
        const brief = document.createElement("small");
        brief.textContent = n.gloss;
        btn.append(brief);
      }
      btn.addEventListener("click", () => this.visit(n.id));
      n.btn = btn;
      return btn;
    }

    // A narrow screen or a very broad family gets a readable indented
    // tree instead of shrinking words into tiny labels or cropping siblings.
    outline() {
      const list = document.createElement("ul");
      list.className = "tree-outline";
      const append = (node, parent) => {
        const item = document.createElement("li");
        if (node.parent?.active) item.classList.add("on-path");
        const row = document.createElement("div");
        if (node.parent?.affix) {
          const affix = document.createElement("span");
          affix.textContent = node.parent.affix;
          row.append(affix);
        }
        row.append(this.button(node, true));
        item.append(row);
        parent.append(item);
        const children = node.outgoing.filter(l => l.to.parent === l);
        if (!children.length) return;
        const nest = document.createElement("ul");
        item.append(nest);
        children.sort((a, b) => Number(b.active) - Number(a.active));
        for (const l of children) append(l.to, nest);
      };
      for (const n of this.rows[0]) append(n, list);
      this.container.replaceChildren(list);
    }

    draw() {
      const el = this.container;
      const width = el.clientWidth;
      const expanded = Boolean(el.closest(".tree-mode"));
      if (!width || el.hidden || (width === this.width && expanded === this.expanded)) return;
      this.width = width;
      this.expanded = expanded;
      const focus = this.nodes.find(n => n.btn === document.activeElement);
      const svg = svgElement("svg", { "aria-hidden": "true", class: "tree-branches" });
      const lines = this.rows.map(row => {
        const line = document.createElement("div");
        line.className = "tree-rank";
        line.append(...row.map(n => this.button(n, expanded)));
        return line;
      });
      el.replaceChildren(svg, ...lines);
      if (width < 415 || lines.some(line => line.scrollWidth > width)) {
        el.toggleAttribute("data-crosslinks", this.nodes.some(n => n.incoming.length > Number(!!n.parent)));
        this.outline();
      } else {
        const origin = el.getBoundingClientRect();
        for (const n of this.nodes) {
          const rect = n.btn.getBoundingClientRect();
          n.x = rect.left + rect.width / 2 - origin.left;
          n.top = rect.top - origin.top;
          n.bottom = rect.bottom - origin.top;
        }
        const all = this.nodes.flatMap(n => n.incoming);
        const links = all.filter(l => l.to.level === l.from.level + 1)
          .sort((a, b) => Number(a.active) - Number(b.active));
        el.toggleAttribute("data-crosslinks", links.length < all.length);
        for (const { from, to, active, affix } of links) {
          const mid = (from.bottom + to.top) / 2;
          const x = (from.x + to.x) / 2;
          const d = `M${from.x},${from.bottom} C${from.x},${mid} ${to.x},${mid} ${to.x},${to.top}`;
          svg.append(svgElement("path", { d, class: active ? "active-branch" : "branch" }));
          if (active && affix && affix.length <= 12) {
            const text = svgElement("text", { x, y: mid + 4, "text-anchor": "middle" });
            text.textContent = affix;
            svg.append(text);
          }
        }
      }
      focus?.btn.focus({ preventScroll: true });
    }
  }

  window.WordFamilyTree = FamilyTree;
})();
