import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { db } from "../lib/Firebase";
import {
  collection, updateDoc, doc, onSnapshot, setDoc, writeBatch,
  query, orderBy, where, serverTimestamp, limit, Timestamp
} from "firebase/firestore";
import { inr, notify } from "../lib/notify";
import { useShopUser } from "./auth-context"; // Adjust path if necessary
import { safeGetJSON, safeSetJSON } from "../lib/safeStorage";
import { subscribeOrders } from "../Catalogue/Orders/ordersSync";
import { usePlanUsage } from "../lib/planUsage";

export interface Notification {
  id: string;
  title?: string;
  message: string;
  read: boolean;
  status?: string;
  category?: string;
  severity?: 'info' | 'success' | 'warning' | 'danger';
  link?: string;
  createdAt?: any;
}

// Minimal projection of the last 7 days of Orders, kept here so other
// hooks (order sound, confirmed-count badge, etc.) can derive what they
// need from this one shared listener instead of opening their own.
export interface RecentOrderSummary {
  id: string;
  status: string;
  createdAt: Date | null;
}

interface NotificationContextType {
  notifications: Notification[];
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  recentOrders: RecentOrderSummary[];
}

const NotificationContext = createContext<NotificationContextType>({
  notifications: [],
  markAsRead: () => { },
  markAllAsRead: () => { },
  recentOrders: [],
});

const NOTIFICATION_SEEN_ORDERS_KEY = "seenOrderNotifications";
const RECENT_ORDERS_DAYS = 7;

// Read during render (useRef initializer), so it must never throw — a
// throw here used to take down the whole app tree, public pages included.
const loadSeenOrderIds = (): string[] => {
  const ids = safeGetJSON<unknown>(NOTIFICATION_SEEN_ORDERS_KEY, []);
  return Array.isArray(ids) ? ids : [];
};

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const currentUser = useShopUser();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [recentOrders, setRecentOrders] = useState<RecentOrderSummary[]>([]);

  // Refs for Global Order Tracking & Audio
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const seenOrdersRef = useRef<Set<string>>(
    new Set(loadSeenOrderIds())
  );

  // ------------------------------------------------------------------
  // 1. Load notifications for the Bell UI in real-time
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!currentUser?.companyId) return;

    const q = query(
      collection(db, "companies", currentUser.companyId, "notifications"),
      orderBy("createdAt", "desc"),
      limit(50)
    );

    const unsub = onSnapshot(q, (snapshot) => {
      const loaded: Notification[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          title: data.title,
          message: data.message,
          read: data.read ?? false,
          status: data.status,
          category: data.category,
          severity: data.severity,
          link: data.link,
          createdAt: data.createdAt,
        };
      });
      setNotifications(loaded);
    });

    return () => unsub();
  }, [currentUser?.companyId]);

  // ------------------------------------------------------------------
  // 2. GLOBAL ORDER TRACKING (Fixes the "Must be on Orders Page" bug)
  // ------------------------------------------------------------------
  // Rides on the shared orders replica (ordersSync.ts) instead of its own
  // onSnapshot: one delta listener serves this, the confirmed-count badge
  // and the Orders page. addedIds only ever holds orders that arrived live,
  // never ones loaded from the cache, so reloads don't replay the sound.
  useEffect(() => {
    const companyId = currentUser?.companyId;
    if (!companyId) {
      setRecentOrders([]);
      return;
    }

    // Initialize audio safely
    if (!audioRef.current) {
      // IMPORTANT: Ensure this path matches the sound file in your public folder
      audioRef.current = new Audio('/notification.mp3');
    }

    return subscribeOrders(companyId, ({ orders }, addedIds) => {
      const since = Date.now() - RECENT_ORDERS_DAYS * 24 * 60 * 60 * 1000;
      setRecentOrders(
        orders
          .filter((o) => o.createdAt.getTime() >= since)
          .map((o) => ({ id: o.id, status: o.status || 'Upcoming', createdAt: o.createdAt }))
      );

      if (!addedIds.length) return;
      const byId = new Map(orders.map((o) => [o.id, o]));
      let updated = false;

      addedIds.forEach((orderId) => {
        const order = byId.get(orderId);
        if (!order || seenOrdersRef.current.has(orderId) || order.status === 'Cancelled') return;

        // Play Sound
        if (audioRef.current) {
          audioRef.current.currentTime = 0;
          audioRef.current.play().catch(console.error);
        }

        window.dispatchEvent(
          new CustomEvent('pdc_notification', {
            detail: {
              type: 'NEW_ORDER',
              invoiceNumber: order.orderId,
              // userName already falls back to the billing name, then 'Anonymous'
              partyName: order.userName && order.userName !== 'Anonymous' ? order.userName : 'Customer',
              amount: Number(order.totalAmount || 0),
              // The order's actual status, so Upcoming and Confirmed get different messages
              status: order.status || 'Upcoming',
              createdAt: order.createdAt.getTime() ? order.createdAt.toISOString() : new Date().toISOString(),
              // Unique Firestore document ID (dedups the notification)
              orderDocId: orderId,
            },
          })
        );

        seenOrdersRef.current.add(orderId);
        updated = true;
      });

      // Update local storage so we remember these between page refreshes
      if (updated) {
        safeSetJSON(NOTIFICATION_SEEN_ORDERS_KEY, Array.from(seenOrdersRef.current));
      }
    });
  }, [currentUser?.companyId]);

  // ------------------------------------------------------------------
  // CUSTOMER REQUESTS (approval / notify me / bulk quote / question)
  // Only requests created AFTER the app opened are listened to, so the
  // old requests are never read again (no replay, no big reads).
  // ------------------------------------------------------------------
  useEffect(() => {
    const companyId = currentUser?.companyId;
    if (!companyId) return;
    const since = Timestamp.now();

    const sources: { col: string; build: (d: any) => { title: string; message: string } | null }[] = [
      {
        col: "AuthorizedUser",
        build: (d) => d.status && d.status !== "pending" ? null : {
          title: "New approval request",
          message: `${d.customerName || "A customer"} (${d.customerNumber || "-"}) wants to view your catalogue. Approve or decline in Requests.`,
        },
      },
      {
        col: "NotifyRequests",
        build: (d) => ({
          title: "Customer wants stock alert",
          message: `${d.customerName || "A customer"} asked to be notified for ${(d.items?.length || 1)} item(s)${d.items?.[0]?.name ? `, e.g. ${d.items[0].name}` : ""}.`,
        }),
      },
      {
        col: "BulkQuoteRequests",
        build: (d) => ({
          title: "New bulk quote request",
          message: `${d.customerName || "A customer"} wants ${d.quantity || "bulk"} of ${d.itemName || "an item"}. Send a quote from Requests.`,
        }),
      },
      {
        col: "PersonalizationRequests",
        build: (d) => ({
          title: "Customer has a question",
          message: `${d.customerName || "A customer"} asked about ${d.itemName || "an item"}. Reply from Requests.`,
        }),
      },
    ];

    const unsubs = sources.map(({ col, build }) =>
      onSnapshot(
        query(collection(db, "companies", companyId, col), where("createdAt", ">", since)),
        (snap) => {
          snap.docChanges().forEach((ch) => {
            if (ch.type !== "added") return;
            const d: any = ch.doc.data();
            const text = build(d);
            if (!text) return;
            notify({
              type: "CUSTOMER_REQUEST",
              category: "order",
              severity: "info",
              title: text.title,
              message: text.message,
              dedupeKey: `${col}_${ch.doc.id}_${d.createdAt?.seconds || ""}`,
              createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : undefined,
            });
          });
        },
        (err) => console.error(`Request listener failed (${col}):`, err)
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [currentUser?.companyId]);

  // ------------------------------------------------------------------
  // 3. FREE PLAN: an order held past the monthly limit
  // ------------------------------------------------------------------
  // Held orders can't be read until the shop upgrades, so this rings and
  // says "an order is waiting" without any customer or amount details.
  const planUsage = usePlanUsage();
  useEffect(() => {
    const companyId = currentUser?.companyId;
    if (!companyId || !planUsage.isLite || planUsage.loading) return;
    const key = `seenHeldOrders_${companyId}`;
    const seen = safeGetJSON<number | null>(key, null);
    const held = planUsage.heldOrders;
    // First look on this device, or orders were opened by an upgrade: remember the count quietly.
    if (seen === null || held <= seen) {
      if (seen === null || held < seen) safeSetJSON(key, held);
      return;
    }
    safeSetJSON(key, held);
    if (!audioRef.current) audioRef.current = new Audio('/notification.mp3');
    audioRef.current.currentTime = 0;
    audioRef.current.play().catch(console.error);
    const waiting = held === 1 ? "A new order is waiting" : `${held} orders are waiting`;
    setDoc(
      doc(db, "companies", companyId, "notifications", `notif_HELD_${planUsage.monthKey}_${held}`),
      { title: "Order waiting", category: "order", severity: "warning", message: `🔒 ${waiting}. Upgrade to open ${held === 1 ? "it" : "them"}.`, status: "HELD_ORDER", read: false, createdAt: serverTimestamp(), amount: 0 },
      { merge: true },
    ).catch(err => console.error("Failed to save held-order notification:", err));
  }, [currentUser?.companyId, planUsage.isLite, planUsage.loading, planUsage.heldOrders, planUsage.monthKey]);

  useEffect(() => {
    if (!currentUser?.companyId) return;

    const handlePdc = async (e: Event) => {
      const detail = (e as CustomEvent).detail;
      let title = "";
      let message = "";
      let category = "payment";
      let severity: "info" | "success" | "warning" | "danger" = "info";
      const party = detail.partyName || "Customer";

      if (detail.custom) {
        // Fired via notify() from anywhere in the app
        title = detail.title;
        message = detail.message;
        category = detail.category;
        severity = detail.severity;
      } else if (detail.type === "NEW_ORDER") {
        category = "order";
        if (detail.status === "Confirmed") {
          title = "Order confirmed";
          message = `${party} (${detail.invoiceNumber || "-"}) · ${inr(detail.amount)}`;
          severity = "success";
        } else {
          // invoiceNumber here is actually "DRAFT-<phoneNumber>", so strip the prefix
          const phoneNumber = detail.invoiceNumber?.replace(/^DRAFT-/, "") || "-";
          title = "New upcoming order";
          message = `${party} (${phoneNumber}) · ${inr(detail.amount)}`;
          severity = "info";
        }
      } else if (detail.type === "PAYMENT_RECEIVED") {
        title = "Payment received";
        message = `${party} paid ${inr(detail.amount)} for order ${detail.invoiceNumber || "-"}`;
        severity = "success";
      } else if (detail.status === "OVERDUE" && detail.chequeNumber && detail.chequeDate) {
        category = "cheque"; severity = "danger";
        title = "Cheque overdue";
        message = `${detail.partyName} · Invoice ${detail.invoiceNumber} · Cheque #${detail.chequeNumber} of ${inr(detail.amount)} was due on ${detail.chequeDate}`;
      } else if (detail.status === "UPCOMING" && detail.chequeNumber && detail.chequeDate) {
        category = "cheque"; severity = "warning";
        title = "Cheque due soon";
        message = `${detail.partyName} · Invoice ${detail.invoiceNumber} · Cheque #${detail.chequeNumber} of ${inr(detail.amount)} on ${detail.chequeDate}`;
      } else if (detail.status === "PAID") {
        severity = "success";
        title = "Payment received";
        message = `${detail.partyName} paid ${inr(detail.amount)} for invoice ${detail.invoiceNumber}`;
      }

      try {
        if (!message) return;
        const exactTimestamp = detail.createdAt ? new Date(detail.createdAt) : null;
        const uniqueIdentifier = detail.dedupeKey || detail.orderDocId || detail.invoiceNumber || Date.now().toString();
        const docIdToUse = `notif_${detail.type}_${uniqueIdentifier}`;
        const notifRef = doc(db, "companies", currentUser.companyId, "notifications", docIdToUse);

        await setDoc(
          notifRef,
          {
            title,
            message,
            category,
            severity,
            link: detail.link || null,
            status: detail.status || detail.type,
            read: false,
            createdAt: exactTimestamp ? Timestamp.fromDate(exactTimestamp) : serverTimestamp(),
            amount: detail.amount || 0,
          },
          { merge: true }
        );
      } catch (err) {
        console.error("Failed to save notification:", err);
      }
    };

    window.addEventListener("pdc_notification", handlePdc);
    return () => window.removeEventListener("pdc_notification", handlePdc);
  }, [currentUser?.companyId]);

  // ------------------------------------------------------------------
  // 4. MARK AS READ FUNCTION
  // ------------------------------------------------------------------
  const markAsRead = useCallback(
    async (id: string) => {
      if (!currentUser?.companyId) return;
      try {
        await updateDoc(
          doc(db, "companies", currentUser.companyId, "notifications", id),
          { read: true }
        );
      } catch (err) {
        console.error("Failed to mark notification as read:", err);
      }
    },
    [currentUser?.companyId]
  );

  // One batched write instead of one updateDoc per notification
  const markAllAsRead = useCallback(async () => {
    if (!currentUser?.companyId) return;
    const unread = notifications.filter((n) => !n.read);
    if (!unread.length) return;
    try {
      const batch = writeBatch(db);
      unread.forEach((n) =>
        batch.update(doc(db, "companies", currentUser.companyId!, "notifications", n.id), { read: true })
      );
      await batch.commit();
    } catch (err) {
      console.error("Failed to mark notifications as read:", err);
    }
  }, [currentUser?.companyId, notifications]);

  return (
    <NotificationContext.Provider value={{ notifications, markAsRead, markAllAsRead, recentOrders }}>
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => useContext(NotificationContext);