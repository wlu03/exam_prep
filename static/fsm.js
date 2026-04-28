/*
 * FSM Editor — adapted from Evan Wallace's "Finite State Machine Designer"
 * https://github.com/evanw/fsm  (MIT License, Copyright (c) 2010 Evan Wallace)
 *
 * Refactored into a multi-instance ES6 class so several canvases can coexist
 * on the same page (one per question). Adds:
 *   - per-instance event handling (no shared globals)
 *   - serialize() / deserialize() for persistence
 *   - toPNG() and toStructuredJSON() for sending to Claude
 *   - onChange callback for save-on-edit
 *   - extended label syntax remains user-driven (PDA: a,X/YX  TM: a/b,R)
 */
"use strict";

(function (global) {
  // ---------- helpers (shared, no state) ----------

  const NODE_RADIUS = 28;
  const SNAP_PADDING = 6;
  const HIT_PADDING = 6;

  const greekLetterNames = [
    "Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta",
    "Iota", "Kappa", "Lambda", "Mu", "Nu", "Xi", "Omicron", "Pi", "Rho",
    "Sigma", "Tau", "Upsilon", "Phi", "Chi", "Psi", "Omega",
  ];

  function convertLatexShortcuts(text) {
    for (let i = 0; i < greekLetterNames.length; i++) {
      const name = greekLetterNames[i];
      text = text.replace(new RegExp("\\\\" + name, "g"), String.fromCharCode(913 + i + (i > 16)));
      text = text.replace(new RegExp("\\\\" + name.toLowerCase(), "g"), String.fromCharCode(945 + i + (i > 16)));
    }
    text = text.replace(/\\epsilon/g, "ε").replace(/\\eps/g, "ε");
    for (let i = 0; i < 10; i++) {
      text = text.replace(new RegExp("_" + i, "g"), String.fromCharCode(8320 + i));
    }
    return text;
  }

  function det(a, b, c, d, e, f, g, h, i) {
    return a * e * i + b * f * g + c * d * h - a * f * h - b * d * i - c * e * g;
  }

  function circleFromThreePoints(x1, y1, x2, y2, x3, y3) {
    const a = det(x1, y1, 1, x2, y2, 1, x3, y3, 1);
    const bx = -det(x1 * x1 + y1 * y1, y1, 1, x2 * x2 + y2 * y2, y2, 1, x3 * x3 + y3 * y3, y3, 1);
    const by = det(x1 * x1 + y1 * y1, x1, 1, x2 * x2 + y2 * y2, x2, 1, x3 * x3 + y3 * y3, x3, 1);
    const c = -det(x1 * x1 + y1 * y1, x1, y1, x2 * x2 + y2 * y2, x2, y2, x3 * x3 + y3 * y3, x3, y3);
    return {
      x: -bx / (2 * a),
      y: -by / (2 * a),
      radius: Math.sqrt(bx * bx + by * by - 4 * a * c) / (2 * Math.abs(a)),
    };
  }

  function fixed(number, digits) {
    return number.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
  }

  function drawArrow(c, x, y, angle) {
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x - 8 * dx + 5 * dy, y - 8 * dy - 5 * dx);
    c.lineTo(x - 8 * dx - 5 * dy, y - 8 * dy + 5 * dx);
    c.fill();
  }

  function drawText(c, originalText, x, y, angleOrNull, isSelected, caretVisible) {
    const text = convertLatexShortcuts(originalText);
    c.font = '18px "Times New Roman", serif';
    const width = c.measureText(text).width;
    x -= width / 2;
    if (angleOrNull != null) {
      const cos = Math.cos(angleOrNull);
      const sin = Math.sin(angleOrNull);
      const cornerPointX = (width / 2 + 5) * (cos > 0 ? 1 : -1);
      const cornerPointY = (10 + 5) * (sin > 0 ? 1 : -1);
      const slide = sin * Math.pow(Math.abs(sin), 40) * cornerPointX - cos * Math.pow(Math.abs(cos), 10) * cornerPointY;
      x += cornerPointX - sin * slide;
      y += cornerPointY + cos * slide;
    }
    if ("advancedFillText" in c) {
      c.advancedFillText(text, originalText, x + width / 2, y, angleOrNull);
    } else {
      x = Math.round(x);
      y = Math.round(y);
      c.fillText(text, x, y + 6);
      if (isSelected && caretVisible) {
        c.beginPath();
        c.moveTo(x + width, y - 10);
        c.lineTo(x + width, y + 10);
        c.stroke();
      }
    }
  }

  // ---------- model classes ----------

  function Node(x, y) {
    this.x = x;
    this.y = y;
    this.mouseOffsetX = 0;
    this.mouseOffsetY = 0;
    this.isAcceptState = false;
    this.text = "";
  }
  Node.prototype.setMouseStart = function (x, y) {
    this.mouseOffsetX = this.x - x;
    this.mouseOffsetY = this.y - y;
  };
  Node.prototype.setAnchorPoint = function (x, y) {
    this.x = x + this.mouseOffsetX;
    this.y = y + this.mouseOffsetY;
  };
  Node.prototype.draw = function (c, isSelected, caretVisible) {
    c.beginPath();
    c.arc(this.x, this.y, NODE_RADIUS, 0, 2 * Math.PI, false);
    c.stroke();
    drawText(c, this.text, this.x, this.y, null, isSelected, caretVisible);
    if (this.isAcceptState) {
      c.beginPath();
      c.arc(this.x, this.y, NODE_RADIUS - 6, 0, 2 * Math.PI, false);
      c.stroke();
    }
  };
  Node.prototype.closestPointOnCircle = function (x, y) {
    const dx = x - this.x;
    const dy = y - this.y;
    const scale = Math.sqrt(dx * dx + dy * dy);
    return { x: this.x + (dx * NODE_RADIUS) / scale, y: this.y + (dy * NODE_RADIUS) / scale };
  };
  Node.prototype.containsPoint = function (x, y) {
    return (x - this.x) * (x - this.x) + (y - this.y) * (y - this.y) < NODE_RADIUS * NODE_RADIUS;
  };

  function Link(a, b) {
    this.nodeA = a;
    this.nodeB = b;
    this.text = "";
    this.lineAngleAdjust = 0;
    this.parallelPart = 0.5;
    this.perpendicularPart = 0;
  }
  Link.prototype.getAnchorPoint = function () {
    const dx = this.nodeB.x - this.nodeA.x;
    const dy = this.nodeB.y - this.nodeA.y;
    const scale = Math.sqrt(dx * dx + dy * dy);
    return {
      x: this.nodeA.x + dx * this.parallelPart - (dy * this.perpendicularPart) / scale,
      y: this.nodeA.y + dy * this.parallelPart + (dx * this.perpendicularPart) / scale,
    };
  };
  Link.prototype.setAnchorPoint = function (x, y) {
    const dx = this.nodeB.x - this.nodeA.x;
    const dy = this.nodeB.y - this.nodeA.y;
    const scale = Math.sqrt(dx * dx + dy * dy);
    this.parallelPart = (dx * (x - this.nodeA.x) + dy * (y - this.nodeA.y)) / (scale * scale);
    this.perpendicularPart = (dx * (y - this.nodeA.y) - dy * (x - this.nodeA.x)) / scale;
    if (this.parallelPart > 0 && this.parallelPart < 1 && Math.abs(this.perpendicularPart) < SNAP_PADDING) {
      this.lineAngleAdjust = (this.perpendicularPart < 0) * Math.PI;
      this.perpendicularPart = 0;
    }
  };
  Link.prototype.getEndPointsAndCircle = function () {
    if (this.perpendicularPart === 0) {
      const midX = (this.nodeA.x + this.nodeB.x) / 2;
      const midY = (this.nodeA.y + this.nodeB.y) / 2;
      const start = this.nodeA.closestPointOnCircle(midX, midY);
      const end = this.nodeB.closestPointOnCircle(midX, midY);
      return { hasCircle: false, startX: start.x, startY: start.y, endX: end.x, endY: end.y };
    }
    const anchor = this.getAnchorPoint();
    const circle = circleFromThreePoints(this.nodeA.x, this.nodeA.y, this.nodeB.x, this.nodeB.y, anchor.x, anchor.y);
    const isReversed = this.perpendicularPart > 0;
    const reverseScale = isReversed ? 1 : -1;
    const startAngle = Math.atan2(this.nodeA.y - circle.y, this.nodeA.x - circle.x) - (reverseScale * NODE_RADIUS) / circle.radius;
    const endAngle = Math.atan2(this.nodeB.y - circle.y, this.nodeB.x - circle.x) + (reverseScale * NODE_RADIUS) / circle.radius;
    return {
      hasCircle: true,
      startX: circle.x + circle.radius * Math.cos(startAngle),
      startY: circle.y + circle.radius * Math.sin(startAngle),
      endX: circle.x + circle.radius * Math.cos(endAngle),
      endY: circle.y + circle.radius * Math.sin(endAngle),
      startAngle, endAngle,
      circleX: circle.x, circleY: circle.y, circleRadius: circle.radius,
      reverseScale, isReversed,
    };
  };
  Link.prototype.draw = function (c, isSelected, caretVisible) {
    const stuff = this.getEndPointsAndCircle();
    c.beginPath();
    if (stuff.hasCircle) {
      c.arc(stuff.circleX, stuff.circleY, stuff.circleRadius, stuff.startAngle, stuff.endAngle, stuff.isReversed);
    } else {
      c.moveTo(stuff.startX, stuff.startY);
      c.lineTo(stuff.endX, stuff.endY);
    }
    c.stroke();
    if (stuff.hasCircle) {
      drawArrow(c, stuff.endX, stuff.endY, stuff.endAngle - stuff.reverseScale * (Math.PI / 2));
    } else {
      drawArrow(c, stuff.endX, stuff.endY, Math.atan2(stuff.endY - stuff.startY, stuff.endX - stuff.startX));
    }
    if (stuff.hasCircle) {
      let startA = stuff.startAngle;
      let endA = stuff.endAngle;
      if (endA < startA) endA += Math.PI * 2;
      const textAngle = (startA + endA) / 2 + stuff.isReversed * Math.PI;
      const textX = stuff.circleX + stuff.circleRadius * Math.cos(textAngle);
      const textY = stuff.circleY + stuff.circleRadius * Math.sin(textAngle);
      drawText(c, this.text, textX, textY, textAngle, isSelected, caretVisible);
    } else {
      const textX = (stuff.startX + stuff.endX) / 2;
      const textY = (stuff.startY + stuff.endY) / 2;
      const textAngle = Math.atan2(stuff.endX - stuff.startX, stuff.startY - stuff.endY);
      drawText(c, this.text, textX, textY, textAngle + this.lineAngleAdjust, isSelected, caretVisible);
    }
  };
  Link.prototype.containsPoint = function (x, y) {
    const stuff = this.getEndPointsAndCircle();
    if (stuff.hasCircle) {
      const dx = x - stuff.circleX;
      const dy = y - stuff.circleY;
      const distance = Math.sqrt(dx * dx + dy * dy) - stuff.circleRadius;
      if (Math.abs(distance) < HIT_PADDING) {
        let angle = Math.atan2(dy, dx);
        let startA = stuff.startAngle;
        let endA = stuff.endAngle;
        if (stuff.isReversed) { const t = startA; startA = endA; endA = t; }
        if (endA < startA) endA += Math.PI * 2;
        if (angle < startA) angle += Math.PI * 2;
        else if (angle > endA) angle -= Math.PI * 2;
        return angle > startA && angle < endA;
      }
    } else {
      const dx = stuff.endX - stuff.startX;
      const dy = stuff.endY - stuff.startY;
      const length = Math.sqrt(dx * dx + dy * dy);
      const percent = (dx * (x - stuff.startX) + dy * (y - stuff.startY)) / (length * length);
      const distance = (dx * (y - stuff.startY) - dy * (x - stuff.startX)) / length;
      return percent > 0 && percent < 1 && Math.abs(distance) < HIT_PADDING;
    }
    return false;
  };

  function SelfLink(node, mouse) {
    this.node = node;
    this.anchorAngle = 0;
    this.mouseOffsetAngle = 0;
    this.text = "";
    if (mouse) this.setAnchorPoint(mouse.x, mouse.y);
  }
  SelfLink.prototype.setMouseStart = function (x, y) {
    this.mouseOffsetAngle = this.anchorAngle - Math.atan2(y - this.node.y, x - this.node.x);
  };
  SelfLink.prototype.setAnchorPoint = function (x, y) {
    this.anchorAngle = Math.atan2(y - this.node.y, x - this.node.x) + this.mouseOffsetAngle;
    const snap = Math.round(this.anchorAngle / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(this.anchorAngle - snap) < 0.1) this.anchorAngle = snap;
    if (this.anchorAngle < -Math.PI) this.anchorAngle += 2 * Math.PI;
    if (this.anchorAngle > Math.PI) this.anchorAngle -= 2 * Math.PI;
  };
  SelfLink.prototype.getEndPointsAndCircle = function () {
    const circleX = this.node.x + 1.5 * NODE_RADIUS * Math.cos(this.anchorAngle);
    const circleY = this.node.y + 1.5 * NODE_RADIUS * Math.sin(this.anchorAngle);
    const circleRadius = 0.75 * NODE_RADIUS;
    const startAngle = this.anchorAngle - Math.PI * 0.8;
    const endAngle = this.anchorAngle + Math.PI * 0.8;
    return {
      hasCircle: true,
      startX: circleX + circleRadius * Math.cos(startAngle),
      startY: circleY + circleRadius * Math.sin(startAngle),
      endX: circleX + circleRadius * Math.cos(endAngle),
      endY: circleY + circleRadius * Math.sin(endAngle),
      startAngle, endAngle, circleX, circleY, circleRadius,
    };
  };
  SelfLink.prototype.draw = function (c, isSelected, caretVisible) {
    const stuff = this.getEndPointsAndCircle();
    c.beginPath();
    c.arc(stuff.circleX, stuff.circleY, stuff.circleRadius, stuff.startAngle, stuff.endAngle, false);
    c.stroke();
    const textX = stuff.circleX + stuff.circleRadius * Math.cos(this.anchorAngle);
    const textY = stuff.circleY + stuff.circleRadius * Math.sin(this.anchorAngle);
    drawText(c, this.text, textX, textY, this.anchorAngle, isSelected, caretVisible);
    drawArrow(c, stuff.endX, stuff.endY, stuff.endAngle + Math.PI * 0.4);
  };
  SelfLink.prototype.containsPoint = function (x, y) {
    const stuff = this.getEndPointsAndCircle();
    const dx = x - stuff.circleX;
    const dy = y - stuff.circleY;
    const distance = Math.sqrt(dx * dx + dy * dy) - stuff.circleRadius;
    return Math.abs(distance) < HIT_PADDING;
  };

  function StartLink(node, start) {
    this.node = node;
    this.deltaX = -50;
    this.deltaY = 0;
    this.text = "";
    if (start) this.setAnchorPoint(start.x, start.y);
  }
  StartLink.prototype.setAnchorPoint = function (x, y) {
    this.deltaX = x - this.node.x;
    this.deltaY = y - this.node.y;
    if (Math.abs(this.deltaX) < SNAP_PADDING) this.deltaX = 0;
    if (Math.abs(this.deltaY) < SNAP_PADDING) this.deltaY = 0;
  };
  StartLink.prototype.getEndPoints = function () {
    const startX = this.node.x + this.deltaX;
    const startY = this.node.y + this.deltaY;
    const end = this.node.closestPointOnCircle(startX, startY);
    return { startX, startY, endX: end.x, endY: end.y };
  };
  StartLink.prototype.draw = function (c, isSelected, caretVisible) {
    const stuff = this.getEndPoints();
    c.beginPath();
    c.moveTo(stuff.startX, stuff.startY);
    c.lineTo(stuff.endX, stuff.endY);
    c.stroke();
    const textAngle = Math.atan2(stuff.startY - stuff.endY, stuff.startX - stuff.endX);
    drawText(c, this.text, stuff.startX, stuff.startY, textAngle, isSelected, caretVisible);
    drawArrow(c, stuff.endX, stuff.endY, Math.atan2(-this.deltaY, -this.deltaX));
  };
  StartLink.prototype.containsPoint = function (x, y) {
    const stuff = this.getEndPoints();
    const dx = stuff.endX - stuff.startX;
    const dy = stuff.endY - stuff.startY;
    const length = Math.sqrt(dx * dx + dy * dy);
    const percent = (dx * (x - stuff.startX) + dy * (y - stuff.startY)) / (length * length);
    const distance = (dx * (y - stuff.startY) - dy * (x - stuff.startX)) / length;
    return percent > 0 && percent < 1 && Math.abs(distance) < HIT_PADDING;
  };

  function TemporaryLink(from, to) { this.from = from; this.to = to; }
  TemporaryLink.prototype.draw = function (c) {
    c.beginPath();
    c.moveTo(this.to.x, this.to.y);
    c.lineTo(this.from.x, this.from.y);
    c.stroke();
    drawArrow(c, this.to.x, this.to.y, Math.atan2(this.to.y - this.from.y, this.to.x - this.from.x));
  };

  // ---------- the editor ----------

  class FSMEditor {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.canvas.tabIndex = 0; // make focusable for keyboard
      this.canvas.style.outline = "none";

      this.nodes = [];
      this.links = [];
      this.selectedObject = null;
      this.currentLink = null;
      this.movingObject = false;
      this.shiftPressed = false;
      this.originalClick = null;
      this.caretVisible = true;
      this.caretTimer = null;

      this.onChange = opts.onChange || (() => {});

      this._bind();
      this._startCaret();
      this.draw();
    }

    _bind() {
      const c = this.canvas;
      c.addEventListener("mousedown", (e) => this._onMouseDown(e));
      c.addEventListener("dblclick", (e) => this._onDoubleClick(e));
      c.addEventListener("mousemove", (e) => this._onMouseMove(e));
      c.addEventListener("mouseup", (e) => this._onMouseUp(e));
      c.addEventListener("contextmenu", (e) => e.preventDefault());
      c.addEventListener("keydown", (e) => this._onKeyDown(e));
      c.addEventListener("keyup", (e) => this._onKeyUp(e));
      c.addEventListener("blur", () => { this.shiftPressed = false; });
    }

    _mousePos(e) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    _selectAt(x, y) {
      for (const n of this.nodes) if (n.containsPoint(x, y)) return n;
      for (const l of this.links) if (l.containsPoint(x, y)) return l;
      return null;
    }

    _snapNode(node) {
      for (const n of this.nodes) {
        if (n === node) continue;
        if (Math.abs(node.x - n.x) < SNAP_PADDING) node.x = n.x;
        if (Math.abs(node.y - n.y) < SNAP_PADDING) node.y = n.y;
      }
    }

    _onMouseDown(e) {
      this.canvas.focus();
      const mouse = this._mousePos(e);
      this.selectedObject = this._selectAt(mouse.x, mouse.y);
      this.movingObject = false;
      this.originalClick = mouse;

      if (this.selectedObject) {
        if (this.shiftPressed && this.selectedObject instanceof Node) {
          this.currentLink = new SelfLink(this.selectedObject, mouse);
        } else {
          this.movingObject = true;
          if (this.selectedObject.setMouseStart) {
            this.selectedObject.setMouseStart(mouse.x, mouse.y);
          }
        }
        this._resetCaret();
      } else if (this.shiftPressed) {
        this.currentLink = new TemporaryLink(mouse, mouse);
      }
      this.draw();
      e.preventDefault();
    }

    _onDoubleClick(e) {
      const mouse = this._mousePos(e);
      this.selectedObject = this._selectAt(mouse.x, mouse.y);
      if (this.selectedObject == null) {
        this.selectedObject = new Node(mouse.x, mouse.y);
        this.nodes.push(this.selectedObject);
        this._resetCaret();
        this._fireChange();
        this.draw();
      } else if (this.selectedObject instanceof Node) {
        this.selectedObject.isAcceptState = !this.selectedObject.isAcceptState;
        this._fireChange();
        this.draw();
      }
    }

    _onMouseMove(e) {
      const mouse = this._mousePos(e);
      if (this.currentLink) {
        let target = this._selectAt(mouse.x, mouse.y);
        if (!(target instanceof Node)) target = null;
        if (this.selectedObject == null) {
          if (target != null) this.currentLink = new StartLink(target, this.originalClick);
          else this.currentLink = new TemporaryLink(this.originalClick, mouse);
        } else {
          if (target === this.selectedObject) {
            this.currentLink = new SelfLink(this.selectedObject, mouse);
          } else if (target != null) {
            this.currentLink = new Link(this.selectedObject, target);
          } else {
            this.currentLink = new TemporaryLink(this.selectedObject.closestPointOnCircle(mouse.x, mouse.y), mouse);
          }
        }
        this.draw();
      }
      if (this.movingObject) {
        this.selectedObject.setAnchorPoint(mouse.x, mouse.y);
        if (this.selectedObject instanceof Node) this._snapNode(this.selectedObject);
        this._fireChange();
        this.draw();
      }
    }

    _onMouseUp() {
      this.movingObject = false;
      if (this.currentLink) {
        if (!(this.currentLink instanceof TemporaryLink)) {
          // If a StartLink for this node exists, replace it
          if (this.currentLink instanceof StartLink) {
            this.links = this.links.filter(
              (l) => !(l instanceof StartLink && l.node === this.currentLink.node)
            );
          }
          this.selectedObject = this.currentLink;
          this.links.push(this.currentLink);
          this._resetCaret();
          this._fireChange();
        }
        this.currentLink = null;
        this.draw();
      }
    }

    _onKeyDown(e) {
      if (e.key === "Shift") {
        this.shiftPressed = true;
        return;
      }
      if (e.key === "Backspace") {
        if (this.selectedObject && "text" in this.selectedObject) {
          this.selectedObject.text = this.selectedObject.text.slice(0, -1);
          this._resetCaret();
          this._fireChange();
          this.draw();
        }
        e.preventDefault();
        return;
      }
      if (e.key === "Delete") {
        if (this.selectedObject) {
          this.nodes = this.nodes.filter((n) => n !== this.selectedObject);
          this.links = this.links.filter(
            (l) =>
              l !== this.selectedObject &&
              l.node !== this.selectedObject &&
              l.nodeA !== this.selectedObject &&
              l.nodeB !== this.selectedObject
          );
          this.selectedObject = null;
          this._fireChange();
          this.draw();
        }
        e.preventDefault();
        return;
      }
      // Plain text characters (length 1, no metaKey)
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (this.selectedObject && "text" in this.selectedObject) {
          this.selectedObject.text += e.key;
          this._resetCaret();
          this._fireChange();
          this.draw();
        }
        e.preventDefault();
      }
    }

    _onKeyUp(e) {
      if (e.key === "Shift") this.shiftPressed = false;
    }

    _startCaret() {
      this.caretTimer = setInterval(() => {
        this.caretVisible = !this.caretVisible;
        if (document.activeElement === this.canvas) this.draw();
      }, 500);
    }

    _resetCaret() {
      this.caretVisible = true;
    }

    _fireChange() {
      try { this.onChange(this.serialize()); } catch (err) { console.error(err); }
    }

    destroy() {
      if (this.caretTimer) clearInterval(this.caretTimer);
    }

    // ---------- public API ----------

    draw() {
      const c = this.canvas.getContext("2d");
      const focused = document.activeElement === this.canvas;
      c.clearRect(0, 0, this.canvas.width, this.canvas.height);
      c.save();
      c.translate(0.5, 0.5);
      c.lineWidth = 1.5;
      for (const n of this.nodes) {
        c.fillStyle = c.strokeStyle = n === this.selectedObject ? "#4f9eff" : "#1a1a1a";
        n.draw(c, n === this.selectedObject, focused && this.caretVisible);
      }
      for (const l of this.links) {
        c.fillStyle = c.strokeStyle = l === this.selectedObject ? "#4f9eff" : "#1a1a1a";
        l.draw(c, l === this.selectedObject, focused && this.caretVisible);
      }
      if (this.currentLink) {
        c.fillStyle = c.strokeStyle = "#888";
        this.currentLink.draw(c, false, false);
      }
      c.restore();
    }

    clear() {
      this.nodes = [];
      this.links = [];
      this.selectedObject = null;
      this._fireChange();
      this.draw();
    }

    isEmpty() {
      return this.nodes.length === 0;
    }

    serialize() {
      const out = { nodes: [], links: [] };
      for (const n of this.nodes) {
        out.nodes.push({ x: n.x, y: n.y, text: n.text, isAcceptState: !!n.isAcceptState });
      }
      for (const l of this.links) {
        if (l instanceof SelfLink) {
          out.links.push({
            type: "SelfLink",
            node: this.nodes.indexOf(l.node),
            text: l.text,
            anchorAngle: l.anchorAngle,
          });
        } else if (l instanceof StartLink) {
          out.links.push({
            type: "StartLink",
            node: this.nodes.indexOf(l.node),
            text: l.text,
            deltaX: l.deltaX,
            deltaY: l.deltaY,
          });
        } else if (l instanceof Link) {
          out.links.push({
            type: "Link",
            nodeA: this.nodes.indexOf(l.nodeA),
            nodeB: this.nodes.indexOf(l.nodeB),
            text: l.text,
            lineAngleAdjust: l.lineAngleAdjust,
            parallelPart: l.parallelPart,
            perpendicularPart: l.perpendicularPart,
          });
        }
      }
      return out;
    }

    deserialize(data) {
      this.nodes = [];
      this.links = [];
      this.selectedObject = null;
      if (!data || !data.nodes) { this.draw(); return; }
      for (const bn of data.nodes) {
        const n = new Node(bn.x, bn.y);
        n.text = bn.text || "";
        n.isAcceptState = !!bn.isAcceptState;
        this.nodes.push(n);
      }
      for (const bl of data.links) {
        let link = null;
        if (bl.type === "SelfLink") {
          link = new SelfLink(this.nodes[bl.node]);
          link.anchorAngle = bl.anchorAngle;
          link.text = bl.text || "";
        } else if (bl.type === "StartLink") {
          link = new StartLink(this.nodes[bl.node]);
          link.deltaX = bl.deltaX;
          link.deltaY = bl.deltaY;
          link.text = bl.text || "";
        } else if (bl.type === "Link") {
          link = new Link(this.nodes[bl.nodeA], this.nodes[bl.nodeB]);
          link.parallelPart = bl.parallelPart;
          link.perpendicularPart = bl.perpendicularPart;
          link.text = bl.text || "";
          link.lineAngleAdjust = bl.lineAngleAdjust || 0;
        }
        if (link) this.links.push(link);
      }
      this.draw();
    }

    /** Render to PNG data URL (no selection highlight). */
    toPNG() {
      const oldSelected = this.selectedObject;
      this.selectedObject = null;
      this.draw();
      const data = this.canvas.toDataURL("image/png");
      this.selectedObject = oldSelected;
      this.draw();
      return data;
    }

    /** Build a normalized representation: states + start + accepts + transitions. */
    toStructuredJSON() {
      // Name each node — fall back to S0, S1, ...
      const stateNames = this.nodes.map((n, i) => (n.text && n.text.trim()) || `S${i}`);
      // De-dup name collisions by suffixing index
      const seen = new Map();
      const uniqueNames = stateNames.map((name, i) => {
        if (seen.has(name)) {
          const next = `${name}_${i}`;
          seen.set(next, true);
          return next;
        }
        seen.set(name, true);
        return name;
      });

      const acceptStates = uniqueNames.filter((_, i) => this.nodes[i].isAcceptState);

      let startState = null;
      const transitions = [];
      for (const l of this.links) {
        if (l instanceof StartLink) {
          startState = uniqueNames[this.nodes.indexOf(l.node)];
        } else if (l instanceof SelfLink) {
          const name = uniqueNames[this.nodes.indexOf(l.node)];
          transitions.push({ from: name, to: name, label: l.text });
        } else if (l instanceof Link) {
          transitions.push({
            from: uniqueNames[this.nodes.indexOf(l.nodeA)],
            to: uniqueNames[this.nodes.indexOf(l.nodeB)],
            label: l.text,
          });
        }
      }

      return {
        states: uniqueNames,
        start_state: startState,
        accept_states: acceptStates,
        transitions,
      };
    }
  }

  global.FSMEditor = FSMEditor;
})(window);
