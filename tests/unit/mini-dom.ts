/**
 * Small HTML DOM for chat webview unit tests. Enough to parse the page, set
 * innerHTML, query, click, and dispatch message events.
 */

export type MiniListener = (event: MiniEvent) => void;

export class MiniEvent {
	target: MiniNode | null;
	currentTarget: MiniNode | null = null;
	defaultPrevented = false;
	propagationStopped = false;
	key?: string;
	constructor(
		public type: string,
		init?: { key?: string }
	) {
		this.target = null;
		this.key = init?.key;
	}
	preventDefault(): void {
		this.defaultPrevented = true;
	}
	stopPropagation(): void {
		this.propagationStopped = true;
	}
}

export class MiniNode {
	parentNode: MiniElement | null = null;
	childNodes: MiniNode[] = [];
	listeners = new Map<string, MiniListener[]>();

	get textContent(): string {
		return this.childNodes.map(n => n.textContent).join('');
	}
	set textContent(value: string) {
		this.childNodes = [new MiniText(String(value ?? ''))];
		this.childNodes[0].parentNode = this as unknown as MiniElement;
	}

	addEventListener(type: string, fn: MiniListener): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}

	dispatchEvent(event: MiniEvent): boolean {
		event.target = event.target ?? this;
		let node: MiniNode | null = this;
		while (node) {
			event.currentTarget = node;
			for (const fn of node.listeners.get(event.type) ?? []) fn(event);
			if (event.propagationStopped) break;
			node = node.parentNode;
		}
		return !event.defaultPrevented;
	}

	appendChild<T extends MiniNode>(child: T): T {
		child.parentNode?.removeChild(child);
		child.parentNode = this as unknown as MiniElement;
		this.childNodes.push(child);
		return child;
	}

	removeChild<T extends MiniNode>(child: T): T {
		this.childNodes = this.childNodes.filter(n => n !== child);
		child.parentNode = null;
		return child;
	}

	insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
		child.parentNode?.removeChild(child);
		child.parentNode = this as unknown as MiniElement;
		const i = before ? this.childNodes.indexOf(before) : -1;
		if (i < 0) this.childNodes.push(child);
		else this.childNodes.splice(i, 0, child);
		return child;
	}

	replaceChild<T extends MiniNode>(next: T, prev: MiniNode): MiniNode {
		const i = this.childNodes.indexOf(prev);
		if (i < 0) return prev;
		next.parentNode?.removeChild(next);
		next.parentNode = this as unknown as MiniElement;
		prev.parentNode = null;
		this.childNodes[i] = next;
		return prev;
	}

	cloneNode(deep = false): MiniNode {
		return new MiniText(this.textContent);
	}
}

export class MiniText extends MiniNode {
	constructor(public data: string) {
		super();
	}
	override get textContent(): string {
		return this.data;
	}
	override set textContent(value: string) {
		this.data = String(value ?? '');
	}
	override cloneNode(): MiniText {
		return new MiniText(this.data);
	}
}

export class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	style: Record<string, string> = {};
	value = '';
	hidden = false;
	scrollTop = 0;
	scrollHeight = 0;
	clientHeight = 0;
	disabled = false;

	constructor(tag: string) {
		super();
		this.tagName = tag.toUpperCase();
	}

	get id(): string {
		return this.getAttribute('id') ?? '';
	}
	set id(value: string) {
		this.setAttribute('id', value);
	}
	get className(): string {
		return this.getAttribute('class') ?? '';
	}
	set className(value: string) {
		this.setAttribute('class', value);
	}

	get classList() {
		const el = this;
		return {
			add: (...names: string[]) => {
				const set = new Set(el.className.split(/\s+/).filter(Boolean));
				for (const n of names) set.add(n);
				el.className = [...set].join(' ');
			},
			remove: (...names: string[]) => {
				const drop = new Set(names);
				el.className = el.className
					.split(/\s+/)
					.filter(n => n && !drop.has(n))
					.join(' ');
			},
			toggle: (name: string, force?: boolean) => {
				const has = el.className.split(/\s+/).includes(name);
				const on = force === undefined ? !has : force;
				if (on) el.classList.add(name);
				else el.classList.remove(name);
				return on;
			},
			contains: (name: string) => el.className.split(/\s+/).includes(name),
		};
	}

	get innerHTML(): string {
		return this.childNodes.map(serialize).join('');
	}
	set innerHTML(html: string) {
		this.childNodes = [];
		for (const child of parseFragment(String(html ?? ''))) this.appendChild(child);
	}

	override get textContent(): string {
		return this.childNodes.map(n => n.textContent).join('');
	}
	override set textContent(value: string) {
		this.childNodes = [];
		this.appendChild(new MiniText(String(value ?? '')));
	}

	getAttribute(name: string): string | null {
		if (name === 'hidden') return this.hidden ? '' : this.attributes.has('hidden') ? '' : null;
		return this.attributes.has(name) ? this.attributes.get(name)! : null;
	}
	setAttribute(name: string, value: string): void {
		this.attributes.set(name, String(value));
		if (name === 'hidden') this.hidden = true;
		if (name === 'class') this.attributes.set('class', String(value));
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === 'hidden') this.hidden = false;
	}

	querySelector(sel: string): MiniElement | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
	querySelectorAll(sel: string): MiniElement[] {
		const out: MiniElement[] = [];
		walk(this, el => {
			if (el !== this && matches(el, sel)) out.push(el);
		});
		return out;
	}

	closest(sel: string): MiniElement | null {
		let node: MiniElement | null = this;
		while (node) {
			if (matches(node, sel)) return node;
			node = node.parentNode;
		}
		return null;
	}

	override cloneNode(deep = false): MiniElement {
		const copy = new MiniElement(this.tagName);
		for (const [k, v] of this.attributes) copy.attributes.set(k, v);
		copy.hidden = this.hidden;
		copy.value = this.value;
		if (deep) {
			for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
		}
		return copy;
	}

	click(): void {
		this.dispatchEvent(new MiniEvent('click'));
	}
	focus(): void {
		/* no-op */
	}
	scrollIntoView(): void {
		/* no-op */
	}
}

export class MiniDocument {
	documentElement: MiniElement;
	body: MiniElement;
	head: MiniElement;
	listeners = new Map<string, MiniListener[]>();

	constructor(html: string) {
		this.documentElement = new MiniElement('html');
		this.head = new MiniElement('head');
		this.body = new MiniElement('body');
		this.documentElement.appendChild(this.head);
		this.documentElement.appendChild(this.body);
		const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
		this.body.innerHTML = bodyMatch ? bodyMatch[1] : html;
	}

	createElement(tag: string): MiniElement {
		return new MiniElement(tag);
	}
	createTextNode(text: string): MiniText {
		return new MiniText(text);
	}
	getElementById(id: string): MiniElement | null {
		let found: MiniElement | null = null;
		walk(this.documentElement, el => {
			if (!found && el.id === id) found = el;
		});
		return found;
	}
	querySelector(sel: string): MiniElement | null {
		return this.documentElement.querySelector(sel) ?? (matches(this.documentElement, sel) ? this.documentElement : null);
	}
	querySelectorAll(sel: string): MiniElement[] {
		const out: MiniElement[] = [];
		walk(this.documentElement, el => {
			if (matches(el, sel)) out.push(el);
		});
		return out;
	}
	addEventListener(type: string, fn: MiniListener): void {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
}

function walk(node: MiniNode, visit: (el: MiniElement) => void): void {
	if (node instanceof MiniElement) visit(node);
	for (const child of node.childNodes) walk(child, visit);
}

function matches(el: MiniElement, selector: string): boolean {
	return selector.split(',').some(part => matchesOne(el, part.trim()));
}

function matchesOne(el: MiniElement, selector: string): boolean {
	if (!selector) return false;
	const attr = /\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/.exec(selector);
	let rest = selector;
	if (attr) {
		const name = attr[1];
		const expected = attr[2] ?? attr[3] ?? attr[4];
		const actual = el.getAttribute(name);
		if (actual == null) return false;
		if (expected !== undefined && actual !== expected) return false;
		rest = selector.replace(attr[0], '');
	}
	const tag = /^[a-zA-Z][\w-]*/.exec(rest);
	if (tag && el.tagName !== tag[0].toUpperCase()) return false;
	if (tag) rest = rest.slice(tag[0].length);
	const id = /#([\w-]+)/.exec(rest);
	if (id && el.id !== id[1]) return false;
	const classes = [...rest.matchAll(/\.([\w-]+)/g)].map(m => m[1]);
	return classes.every(c => el.classList.contains(c));
}

function serialize(node: MiniNode): string {
	if (node instanceof MiniText) return escapeText(node.data);
	if (!(node instanceof MiniElement)) return '';
	const attrs = [...node.attributes.entries()]
		.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
		.join('');
	const hidden = node.hidden && !node.attributes.has('hidden') ? ' hidden' : '';
	return `<${node.tagName.toLowerCase()}${attrs}${hidden}>${node.childNodes.map(serialize).join('')}</${node.tagName.toLowerCase()}>`;
}

function escapeText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeAttr(text: string): string {
	return escapeText(text).replace(/"/g, '&quot;');
}

function parseFragment(html: string): MiniNode[] {
	const root = new MiniElement('div');
	const stack: MiniElement[] = [root];
	const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html))) {
		if (m[0].startsWith('<!--')) continue;
		if (m[3] != null) {
			stack[stack.length - 1].appendChild(new MiniText(decode(m[3])));
			continue;
		}
		const tag = m[1].toLowerCase();
		const closing = m[0].startsWith('</');
		if (closing) {
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i].tagName === tag.toUpperCase()) {
					stack.length = i;
					break;
				}
			}
			continue;
		}
		const el = new MiniElement(tag);
		parseAttrs(el, m[2] ?? '');
		stack[stack.length - 1].appendChild(el);
		if (!VOID.has(tag) && !/\/\s*$/.test(m[2] ?? '')) stack.push(el);
	}
	return root.childNodes;
}

function parseAttrs(el: MiniElement, raw: string): void {
	const re = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(raw))) {
		if (m[1] === '/') continue;
		el.setAttribute(m[1], decode(m[2] ?? m[3] ?? m[4] ?? ''));
	}
}

function decode(text: string): string {
	return text
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
