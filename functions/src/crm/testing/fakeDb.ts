// Minimal in-memory stand-in for the Admin Firestore API, covering only what
// the CRM service uses. Test-only: excluded from the functions build.
/* eslint-disable @typescript-eslint/no-explicit-any */

type Data = Record<string, any>;
type Op = "==" | "<=" | "<" | ">=" | ">" | "array-contains" | "in";

function clone<T>(v: T): T {
    if (v instanceof Date) return new Date(v.getTime()) as any;
    if (Array.isArray(v)) return v.map(clone) as any;
    if (v && typeof v === "object") {
        const o: Data = {};
        for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = clone(x);
        return o as T;
    }
    return v;
}

const getPath = (d: Data, path: string) => path.split(".").reduce((o: any, k) => (o == null ? undefined : o[k]), d);
const cmp = (a: any, b: any) => {
    const x = a instanceof Date ? a.getTime() : a;
    const y = b instanceof Date ? b.getTime() : b;
    return x < y ? -1 : x > y ? 1 : 0;
};

let autoId = 0;

class Snap {
    constructor(
        public ref: DocRef,
        private d: Data | undefined,
    ) {}
    get exists() {
        return this.d !== undefined;
    }
    get id() {
        return this.ref.id;
    }
    data() {
        return this.d === undefined ? undefined : clone(this.d);
    }
}

class QuerySnap {
    constructor(public docs: Snap[]) {}
    get empty() {
        return this.docs.length === 0;
    }
    get size() {
        return this.docs.length;
    }
}

export class FakeDb {
    store = new Map<string, Data>();
    doc(path: string) {
        return new DocRef(this, path);
    }
    collection(path: string) {
        return new Query(this, path, [], Infinity);
    }
    batch() {
        const ops: (() => void)[] = [];
        const b = {
            set: (r: DocRef, d: Data, o?: {merge?: boolean}) => {
                ops.push(() => r._set(d, o));
                return b;
            },
            update: (r: DocRef, d: Data) => {
                ops.push(() => r._update(d));
                return b;
            },
            commit: async () => {
                ops.forEach((f) => f());
            },
        };
        return b;
    }
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
        const writes: (() => void)[] = [];
        const tx = {
            get: async (r: DocRef | Query) => {
                if (writes.length)
                    throw new Error("Firestore transactions require all reads to be executed before all writes.");
                return r.get();
            },
            set: (r: DocRef, d: Data, o?: {merge?: boolean}) => {
                writes.push(() => r._set(d, o));
                return tx;
            },
            update: (r: DocRef, d: Data) => {
                if (!this.store.has(r.path)) throw new Error(`NOT_FOUND: ${r.path}`);
                writes.push(() => r._update(d));
                return tx;
            },
            delete: (r: DocRef) => {
                writes.push(() => this.store.delete(r.path));
                return tx;
            },
        };
        const out = await fn(tx);
        writes.forEach((w) => w());
        return out;
    }
    /** Every document directly inside a collection path. */
    all(col: string) {
        const depth = col.split("/").length + 1;
        return [...this.store.entries()]
            .filter(([p]) => p.startsWith(col + "/") && p.split("/").length === depth)
            .map(([p, d]) => ({id: p.split("/").pop()!, path: p, ...clone(d)}));
    }
}

export class DocRef {
    constructor(
        private db: FakeDb,
        public path: string,
    ) {}
    get id() {
        return this.path.split("/").pop()!;
    }
    collection(name: string) {
        return new Query(this.db, `${this.path}/${name}`, [], Infinity);
    }
    async get() {
        return new Snap(this, this.db.store.has(this.path) ? clone(this.db.store.get(this.path)!) : undefined);
    }
    async set(d: Data, o?: {merge?: boolean}) {
        this._set(d, o);
    }
    async update(d: Data) {
        this._update(d);
    }
    async delete() {
        this.db.store.delete(this.path);
    }
    _set(d: Data, o?: {merge?: boolean}) {
        const cur = o?.merge ? this.db.store.get(this.path) || {} : {};
        this.db.store.set(this.path, {...cur, ...clone(d)});
    }
    _update(d: Data) {
        const cur = this.db.store.get(this.path);
        if (!cur) throw new Error(`NOT_FOUND: ${this.path}`);
        const next = clone(cur);
        for (const [k, v] of Object.entries(d)) {
            if (v === undefined) continue;
            const parts = k.split(".");
            let o = next;
            for (const p of parts.slice(0, -1)) o = o[p] ??= {};
            o[parts[parts.length - 1]] = clone(v);
        }
        this.db.store.set(this.path, next);
    }
}

export class Query {
    constructor(
        private db: FakeDb,
        private col: string,
        private filters: [string, Op, any][],
        private max: number,
    ) {}
    doc(id?: string) {
        return new DocRef(this.db, `${this.col}/${id ?? `auto${++autoId}`}`);
    }
    where(f: string, op: Op, v: any) {
        return new Query(this.db, this.col, [...this.filters, [f, op, v]], this.max);
    }
    limit(n: number) {
        return new Query(this.db, this.col, this.filters, n);
    }
    orderBy() {
        return this;
    }
    async get() {
        const depth = this.col.split("/").length + 1;
        const docs: Snap[] = [];
        for (const [p, d] of this.db.store.entries()) {
            if (!p.startsWith(this.col + "/") || p.split("/").length !== depth) continue;
            const ok = this.filters.every(([f, op, v]) => {
                const x = getPath(d, f);
                if (op === "array-contains") return Array.isArray(x) && x.includes(v);
                if (op === "in") return Array.isArray(v) && v.includes(x);
                if (x === undefined || x === null) return false;
                const c = cmp(x, v);
                return op === "=="
                    ? c === 0
                    : op === "<="
                      ? c <= 0
                      : op === "<"
                        ? c < 0
                        : op === ">="
                          ? c >= 0
                          : c > 0;
            });
            if (ok) docs.push(new Snap(new DocRef(this.db, p), clone(d)));
            if (docs.length >= this.max) break;
        }
        return new QuerySnap(docs);
    }
}
