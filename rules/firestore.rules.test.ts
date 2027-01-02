import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
    assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
    arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch,
    type Firestore,
} from 'firebase/firestore';
import { istMonthKey } from '../src/lib/usageMonth';

let env: RulesTestEnvironment;
const MONTH = istMonthKey(new Date());
const DAY = 86_400_000;

beforeAll(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-sellar',
        firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    });
});
afterAll(() => env?.cleanup());

/** Writes past the rules, for set-up. */
const seed = (fn: (db: Firestore) => Promise<unknown>) =>
    env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore() as unknown as Firestore); });

const as = (uid: string, companyId: string, role = 'Owner') =>
    env.authenticatedContext(uid, { companyId, role }).firestore() as unknown as Firestore;
const guest = () => env.unauthenticatedContext().firestore() as unknown as Firestore;

const LITE = 'CMP-FREE', PAID = 'CMP-PAID', ENDED = 'CMP-ENDED';

beforeEach(async () => {
    await env.clearFirestore();
    await seed(async (db) => {
        const b = writeBatch(db);
        const inDays = (n: number) => Timestamp.fromMillis(Date.now() + n * DAY);
        b.set(doc(db, `companies/${LITE}`), { name: 'Free', pack: 'enterprise_lite', validity: 'active', expiryDate: null, hasPaid: false, ownerUID: 'freeOwner' });
        b.set(doc(db, `companies/${PAID}`), { name: 'Paid', pack: 'pos_pro', validity: 'active', expiryDate: inDays(100), hasPaid: true, ownerUID: 'paidOwner' });
        b.set(doc(db, `companies/${ENDED}`), { name: 'Ended', pack: 'pos_pro', validity: 'active', expiryDate: inDays(-2), hasPaid: true, ownerUID: 'endedOwner' });
        b.set(doc(db, `companies/${LITE}/users/freeOwner`), { role: 'Owner', name: 'F' });
        b.set(doc(db, `companies/${PAID}/users/paidOwner`), { role: 'Owner', name: 'P' });
        b.set(doc(db, `companies/${PAID}/users/manager`), { role: 'Manager', name: 'M' });
        b.set(doc(db, `companies/${PAID}/users/cashier`), { role: 'Salesman', name: 'C' });
        b.set(doc(db, `companies/${ENDED}/users/endedOwner`), { role: 'Owner', name: 'E' });
        await b.commit();
    });
});

/** A bill saved the way the app does it: the bill and the counter in one write. */
const bill = (db: Firestore, companyId: string, id: string, sales: number) => {
    const b = writeBatch(db);
    b.set(doc(db, `companies/${companyId}/sales/${id}`), { totalAmount: 10, usageMonth: MONTH });
    b.set(doc(db, `companies/${companyId}/usage/${MONTH}`), { sales }, { merge: true });
    return b.commit();
};
const setUsage = (companyId: string, key: string, data: object) =>
    seed((db) => setDoc(doc(db, `companies/${companyId}/usage/${key}`), data));

describe('sale bills', () => {
    it('free: a bill that also moves the counter is saved', async () => {
        await assertSucceeds(bill(as('freeOwner', LITE), LITE, 'b1', 1));
    });
    it('free: a bill that skips the counter is refused', async () => {
        await assertFails(setDoc(doc(as('freeOwner', LITE), `companies/${LITE}/sales/b1`), { totalAmount: 10, usageMonth: MONTH }));
    });
    it('free: the 50th bill is saved, the 51st is refused', async () => {
        await setUsage(LITE, MONTH, { sales: 49 });
        await assertSucceeds(bill(as('freeOwner', LITE), LITE, 'b50', 50));
        await assertFails(bill(as('freeOwner', LITE), LITE, 'b51', 51));
    });
    it('paid: bills need no counter; a paid plan that has ended cannot bill', async () => {
        await assertSucceeds(setDoc(doc(as('paidOwner', PAID), `companies/${PAID}/sales/b1`), { totalAmount: 10 }));
        await assertFails(setDoc(doc(as('endedOwner', ENDED), `companies/${ENDED}/sales/b1`), { totalAmount: 10 }));
    });
});

describe('usage counters', () => {
    it('never go down, and the item count is not writable', async () => {
        await setUsage(LITE, MONTH, { sales: 20 });
        await setUsage(LITE, 'totals', { items: 90 });
        const db = as('freeOwner', LITE);
        await assertFails(setDoc(doc(db, `companies/${LITE}/usage/${MONTH}`), { sales: 0 }, { merge: true }));
        await assertFails(deleteDoc(doc(db, `companies/${LITE}/usage/${MONTH}`)));
        await assertFails(setDoc(doc(db, `companies/${LITE}/usage/totals`), { items: 0 }));
    });
    it('customers cannot move the bill counter', async () => {
        await assertFails(setDoc(doc(guest(), `companies/${LITE}/usage/${MONTH}`), { sales: 1 }));
    });
});

describe('items', () => {
    const item = (db: Firestore, cid: string) => setDoc(doc(db, `companies/${cid}/items/i1`), { name: 'Tea', stock: 5 });
    it('free: the 100th item is saved, the 101st is refused', async () => {
        await setUsage(LITE, 'totals', { items: 99 });
        await assertSucceeds(item(as('freeOwner', LITE), LITE));
        await seed((db) => deleteDoc(doc(db, `companies/${LITE}/items/i1`)));
        await setUsage(LITE, 'totals', { items: 100 });
        await assertFails(item(as('freeOwner', LITE), LITE));
    });
    it('paid: no item limit', async () => {
        await setUsage(PAID, 'totals', { items: 5000 });
        await assertSucceeds(item(as('paidOwner', PAID), PAID));
    });
    it('checkout can lower stock and nothing else', async () => {
        await seed((db) => item(db, PAID));
        const ref = doc(guest(), `companies/${PAID}/items/i1`);
        await assertSucceeds(updateDoc(ref, { stock: 4 }));
        await assertFails(updateDoc(ref, { isListed: true }));
        await assertFails(updateDoc(ref, { mrp: 1 }));
    });
});

describe('online orders', () => {
    const order = (db: Firestore, cid: string, coll: string, usage: object, status = 'Confirmed', id = 'o1') => {
        const b = writeBatch(db);
        b.set(doc(db, `companies/${cid}/${coll}/${id}`), { status, usageMonth: MONTH, userName: 'A', userLoginPhone: '9876543210' });
        b.set(doc(db, `companies/${cid}/usage/${MONTH}`), usage, { merge: true });
        return b.commit();
    };
    it('free: the 10th order goes through, the 11th can only be held', async () => {
        await setUsage(LITE, MONTH, { orders: 9 });
        await assertSucceeds(order(guest(), LITE, 'Orders', { orders: 10 }));
        await assertFails(order(guest(), LITE, 'Orders', { orders: 11 }, 'Confirmed', 'o2'));
        await assertSucceeds(order(guest(), LITE, 'heldOrders', { heldOrders: 1 }, 'Held', 'o2'));
    });
    it('free: no counter, or an unconfirmed cart, is refused', async () => {
        await assertFails(setDoc(doc(guest(), `companies/${LITE}/Orders/o1`), { status: 'Confirmed', usageMonth: MONTH }));
        await assertFails(setDoc(doc(guest(), `companies/${LITE}/Orders/upcoming_x`), { status: 'Upcoming' }));
    });
    it('nobody can open a held order, the owner included', async () => {
        await seed((db) => setDoc(doc(db, `companies/${LITE}/heldOrders/h1`), { userName: 'A' }));
        await assertFails(getDoc(doc(as('freeOwner', LITE), `companies/${LITE}/heldOrders/h1`)));
        await assertFails(getDocs(collection(as('freeOwner', LITE), `companies/${LITE}/heldOrders`)));
        await assertFails(deleteDoc(doc(as('freeOwner', LITE), `companies/${LITE}/heldOrders/h1`)));
    });
    it('a visitor keeps their own draft cart: start, read, change, remove', async () => {
        const ref = doc(guest(), `companies/${PAID}/Orders/upcoming_9876543210`);
        await assertSucceeds(getDoc(ref)); // not there yet
        await assertSucceeds(setDoc(ref, { status: 'Upcoming', items: [] }, { merge: true }));
        await assertSucceeds(getDoc(ref));
        await assertSucceeds(setDoc(ref, { status: 'Upcoming', items: [1] }, { merge: true }));
        await assertSucceeds(updateDoc(ref, { userName: 'Asha' }));
        await assertSucceeds(deleteDoc(ref));
        await assertSucceeds(setDoc(doc(guest(), `companies/${PAID}/Orders/o1`), { status: 'Confirmed' }));
    });
    it('visitors and other shops cannot read, change or delete orders', async () => {
        await seed(async (db) => {
            await setDoc(doc(db, `companies/${PAID}/Orders/o1`), { status: 'Confirmed', userName: 'A' });
            await setDoc(doc(db, `companies/${PAID}/Orders/upcoming_1`), { status: 'Confirmed', userName: 'B' });
        });
        for (const db of [guest(), as('freeOwner', LITE)]) {
            await assertFails(getDocs(collection(db, `companies/${PAID}/Orders`)));
            for (const id of ['o1', 'upcoming_1']) {
                const ref = doc(db, `companies/${PAID}/Orders/${id}`);
                await assertFails(getDoc(ref));
                await assertFails(updateDoc(ref, { status: 'Upcoming' }));
                await assertFails(deleteDoc(ref));
            }
        }
    });
    it('the shop sees and manages all its orders', async () => {
        await seed((db) => setDoc(doc(db, `companies/${PAID}/Orders/o1`), { status: 'Confirmed' }));
        const db = as('cashier', PAID, 'Salesman');
        await assertSucceeds(getDocs(collection(db, `companies/${PAID}/Orders`)));
        await assertSucceeds(updateDoc(doc(db, `companies/${PAID}/Orders/o1`), { status: 'Packed' }));
        await assertSucceeds(setDoc(doc(db, `companies/${PAID}/Orders/o2`), { status: 'Completed' }));
        await assertSucceeds(deleteDoc(doc(db, `companies/${PAID}/Orders/o1`)));
    });
});

describe('customer requests', () => {
    const KINDS = ['NotifyRequests', 'BulkQuoteRequests', 'PersonalizationRequests'];

    it('free: refused, since the shop cannot open them; an old one cannot be changed', async () => {
        for (const kind of KINDS) await assertFails(setDoc(doc(guest(), `companies/${LITE}/${kind}/9999`), { customerNumber: '9999' }));
        await seed((db) => setDoc(doc(db, `companies/${LITE}/NotifyRequests/8888`), { customerNumber: '8888' }));
        await assertFails(updateDoc(doc(guest(), `companies/${LITE}/NotifyRequests/8888`), { inStock: true }));
    });
    it('paid: open to customers', async () => {
        for (const kind of KINDS) await assertSucceeds(setDoc(doc(guest(), `companies/${PAID}/${kind}/9999`), { customerNumber: '9999' }));
        await assertSucceeds(updateDoc(doc(guest(), `companies/${PAID}/NotifyRequests/9999`), { inStock: true }));
    });
    it('free: a customer can still ask for approval, and the owner approves', async () => {
        await assertSucceeds(setDoc(doc(guest(), `companies/${LITE}/AuthorizedUser/7777`), { customerNumber: '7777', status: 'pending' }));
        await assertSucceeds(updateDoc(doc(as('freeOwner', LITE), `companies/${LITE}/AuthorizedUser/7777`), { status: 'approved' }));
    });
});

describe('one login at a time', () => {
    it('the owner saves their own active login; nobody else can', async () => {
        const login = { activeLogin: { device: 'phone-12345', at: 1 } };
        await assertSucceeds(updateDoc(doc(as('freeOwner', LITE), `companies/${LITE}/users/freeOwner`), login));
        await assertFails(updateDoc(doc(as('paidOwner', PAID), `companies/${LITE}/users/freeOwner`), login));
    });
});

describe('company record', () => {
    it('members cannot change the plan, the owner or the reset phone', async () => {
        const ref = doc(as('freeOwner', LITE), `companies/${LITE}`);
        for (const change of [
            { pack: 'enterprise' }, { expiryDate: Timestamp.now() }, { hasPaid: true }, { validity: 'x' },
            { referralDetails: { referrerId: 'me' } }, { accountOwner: 'agent' }, { ownerUID: 'me' }, { ownerPhoneNumber: '9999999999' },
        ]) await assertFails(updateDoc(ref, change));
        await assertSucceeds(updateDoc(ref, { customDomain: 'myshop' }));
    });
});

describe('staff', () => {
    const user = (db: Firestore, uid: string) => doc(db, `companies/${PAID}/users/${uid}`);
    const grant = (perms: unknown) => seed((db) => setDoc(doc(db, `companies/${PAID}/permissions/Manager`), { allowedPermissions: perms }));

    it('a cashier edits their own profile, not their role or anyone else', async () => {
        const db = as('cashier', PAID, 'Salesman');
        await assertSucceeds(updateDoc(user(db, 'cashier'), { name: 'New name', lastLoginAt: Timestamp.now() }));
        await assertFails(updateDoc(user(db, 'cashier'), { role: 'Owner' }));
        await assertFails(updateDoc(user(db, 'manager'), { name: 'x' }));
        await assertFails(setDoc(user(db, 'ghost'), { role: 'Owner' }));
        await assertFails(deleteDoc(user(db, 'manager')));
    });
    it('a login token that still says Owner gives nothing once the role changed', async () => {
        await assertFails(updateDoc(user(as('cashier', PAID, 'Owner'), 'cashier'), { role: 'Owner' }));
    });
    it('"Manage users" can change staff, but not touch or make an owner', async () => {
        const db = as('manager', PAID, 'Manager');
        await assertFails(updateDoc(user(db, 'cashier'), { role: 'Manager' }));
        await grant(['ManageUsers']);
        await assertSucceeds(updateDoc(user(db, 'cashier'), { role: 'Manager' }));
        await assertFails(updateDoc(user(db, 'cashier'), { role: 'Owner' }));
        await assertFails(updateDoc(user(db, 'manager'), { role: 'Owner' }));
        await assertFails(updateDoc(user(db, 'paidOwner'), { role: 'Salesman' }));
    });
    it('the owner changes any role', async () => {
        await assertSucceeds(updateDoc(user(as('paidOwner', PAID), 'cashier'), { role: 'Manager' }));
    });
    it('permissions: the owner, or a role allowed to', async () => {
        const perm = (db: Firestore, coll: string) => setDoc(doc(db, `companies/${PAID}/${coll}/Salesman`), { allowedPermissions: ['X'] });
        for (const coll of ['permissions', 'cata_permissions']) {
            await assertFails(perm(as('cashier', PAID, 'Salesman'), coll));
            await assertFails(perm(as('manager', PAID, 'Manager'), coll));
            await assertSucceeds(perm(as('paidOwner', PAID), coll));
        }
        await grant(['SetPermissions']);
        await assertSucceeds(perm(as('manager', PAID, 'Manager'), 'permissions'));
        await grant('["ViewReports","SetPermissions"]'); // old docs: a JSON string
        await assertSucceeds(perm(as('manager', PAID, 'Manager'), 'permissions'));
        await grant('["ViewReports"]');
        await assertFails(perm(as('manager', PAID, 'Manager'), 'permissions'));
    });
    it('everyday collections still work for staff', async () => {
        const db = as('cashier', PAID, 'Salesman');
        for (const path of ['customers/c1', 'expenses/e1', 'counters/invoiceCounter', 'loyaltyLedger/l1', 'purchases/p1']) {
            await assertSucceeds(setDoc(doc(db, `companies/${PAID}/${path}`), { a: 1 }));
        }
    });
});

describe('partners', () => {
    const start = { name: 'Ravi', role: 'agent', tier: 'Bronze', unpaidBalance: 0, totalEarned: 0, minPayoutLimit: 500 };
    const agent = () => as('agent1', '', 'agent');
    // Sign-up, KYC, payout details and withdrawals go through the saathi* functions.
    it('cannot write their own partner record', async () => {
        await assertFails(setDoc(doc(agent(), 'agents/agent1'), start));
    });
    it('cannot raise their own balance or tier, or set payout details; can save a nominee', async () => {
        await seed((db) => setDoc(doc(db, 'agents/agent1'), start));
        const ref = doc(agent(), 'agents/agent1');
        await assertFails(updateDoc(ref, { unpaidBalance: 100000 }));
        await assertFails(updateDoc(ref, { tier: 'Platinum' }));
        await assertFails(updateDoc(ref, { upiId: 'ravi@upi' }));
        await assertFails(setDoc(doc(agent(), 'agents/agent1/private/payout'), { upiId: 'ravi@upi' }));
        await assertSucceeds(updateDoc(ref, { nominee: { name: 'Sita', relation: 'Wife', phone: '' } }));
    });
    it('cannot file payout requests; old ones stay readable', async () => {
        await seed(async (db) => {
            await setDoc(doc(db, 'agents/agent1'), { ...start, unpaidBalance: 1500 });
            await setDoc(doc(db, 'payoutRequests/r1'), { agentId: 'agent1', amount: 500, status: 'paid' });
        });
        await assertFails(setDoc(doc(collection(agent(), 'payoutRequests')), { agentId: 'agent1', amount: 500, status: 'pending' }));
        await assertSucceeds(getDoc(doc(agent(), 'payoutRequests/r1')));
    });
    it('see their own alerts only; flags and secrets are closed', async () => {
        await seed(async (db) => {
            await setDoc(doc(db, 'alerts/a1'), { assignee: 'agent', agentId: 'agent1' });
            await setDoc(doc(db, 'alerts/a2'), { assignee: 'sellar', agentId: 'agent1' });
            await setDoc(doc(db, 'alerts/a3'), { assignee: 'agent', agentId: 'agent2' });
            await setDoc(doc(db, 'flags/f1'), { companyId: LITE });
            await setDoc(doc(db, 'signupIndex/phone:919876543210'), { companyId: LITE });
        });
        await assertSucceeds(getDoc(doc(agent(), 'alerts/a1')));
        await assertFails(getDoc(doc(agent(), 'alerts/a2')));
        await assertFails(getDoc(doc(agent(), 'alerts/a3')));
        await assertFails(getDoc(doc(agent(), 'flags/f1')));
        await assertFails(getDoc(doc(agent(), 'signupIndex/phone:919876543210')));
    });
    it('list their alerts and tick one off, nothing more', async () => {
        await seed(async (db) => {
            await setDoc(doc(db, 'alerts/a1'), { assignee: 'agent', agentId: 'agent1', status: 'open', message: 'Call' });
            await setDoc(doc(db, 'alerts/a2'), { assignee: 'sellar', agentId: null, status: 'open' });
            await setDoc(doc(db, 'alerts/a3'), { assignee: 'agent', agentId: 'agent2', status: 'open' });
        });
        // The query the "Call now" card runs.
        await assertSucceeds(getDocs(query(collection(agent(), 'alerts'), where('assignee', '==', 'agent'), where('agentId', '==', 'agent1'))));
        await assertFails(getDocs(collection(agent(), 'alerts')));
        await assertFails(updateDoc(doc(agent(), 'alerts/a1'), { status: 'done', message: 'x' }));
        await assertFails(updateDoc(doc(agent(), 'alerts/a1'), { agentId: 'agent2' }));
        await assertFails(updateDoc(doc(agent(), 'alerts/a3'), { status: 'done' }));
        await assertSucceeds(updateDoc(doc(agent(), 'alerts/a1'), { status: 'done', doneAt: serverTimestamp() }));
    });
    it('save their own devices only', async () => {
        const save = (id: string) => setDoc(doc(agent(), 'partnerDevices/agent1'), { deviceIds: arrayUnion(id), updatedAt: serverTimestamp() }, { merge: true });
        await assertSucceeds(save('d1'));
        await assertSucceeds(save('d2'));
        await assertFails(setDoc(doc(agent(), 'partnerDevices/agent2'), { deviceIds: ['d1'] }));
        await assertFails(getDoc(doc(agent(), 'partnerDevices/agent1')));
    });
});
