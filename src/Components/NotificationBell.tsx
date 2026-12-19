import React, { useState } from "react";
import { useNotifications } from "../context/NotificationContext";
import { FiBell } from "react-icons/fi";
import { ShoppingBag, IndianRupee, PackageX, Clock, Landmark, Receipt, BellOff } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../Components/ui/popover";

const CATEGORY_ICON: Record<string, React.ReactNode> = {
  order: <ShoppingBag size={16} />,
  payment: <IndianRupee size={16} />,
  sale: <Receipt size={16} />,
  stock: <PackageX size={16} />,
  due: <Clock size={16} />,
  cheque: <Landmark size={16} />,
};

const SEVERITY_STYLE: Record<string, { chip: string; bar: string }> = {
  success: { chip: "bg-green-100 text-green-700", bar: "border-l-green-500" },
  warning: { chip: "bg-amber-100 text-amber-700", bar: "border-l-amber-500" },
  danger: { chip: "bg-red-100 text-red-700", bar: "border-l-red-500" },
  info: { chip: "bg-blue-100 text-blue-700", bar: "border-l-blue-500" },
};

const timeAgo = (seconds?: number) => {
  if (!seconds) return "";
  const diff = Math.floor(Date.now() / 1000 - seconds);
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hr ago`;
  return new Date(seconds * 1000).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

const NotificationBell: React.FC = () => {
  const { notifications, markAllAsRead } = useNotifications();
  const [visibleCount, setVisibleCount] = useState(8);
  // Ids that were unread when the bell opened, so they stay highlighted while it is open
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());

  const unreadCount = notifications.filter((n) => !n.read).length;

  const handleOpenChange = (open: boolean) => {
    if (open) {
      setVisibleCount(8);
      setFreshIds(new Set(notifications.filter((n) => !n.read).map((n) => n.id)));
      markAllAsRead();
    } else {
      setFreshIds(new Set());
    }
  };

  return (
    <Popover onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <div className="cursor-pointer relative z-30 flex items-center justify-center p-2 rounded-md hover:bg-slate-200 transition-colors" aria-label="Notifications">
          <FiBell className="w-5 h-5" />
          {unreadCount > 0 && (
            <span className="absolute top-0 right-0 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full translate-x-1 -translate-y-1">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </div>
      </PopoverTrigger>

      <PopoverContent align="end" sideOffset={8} className="z-[9999] w-80 max-w-[90vw] p-0 shadow-lg sm:max-w-sm">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <b className="text-sm text-gray-800">Notifications</b>
          {freshIds.size > 0 && <span className="text-xs text-gray-500">{freshIds.size} new</span>}
        </div>

        {notifications.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-gray-500">
            <BellOff size={24} />
            <p className="text-sm">You're all caught up</p>
          </div>
        ) : (
          <>
            <div className="max-h-96 overflow-y-auto">
              {notifications.slice(0, visibleCount).map((n) => {
                const sev = SEVERITY_STYLE[n.severity || "info"];
                const isFresh = freshIds.has(n.id);
                return (
                  <div
                    key={n.id}
                    className={`flex gap-3 border-b border-l-4 px-3 py-3 ${sev.bar} ${isFresh ? "bg-slate-50" : "bg-white"}`}
                  >
                    <span className={`mt-0.5 inline-grid h-8 w-8 flex-none place-items-center rounded-full ${sev.chip}`}>
                      {CATEGORY_ICON[n.category || "payment"] ?? CATEGORY_ICON.payment}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold leading-snug text-gray-800">
                          {n.title || "Update"}
                        </p>
                        {isFresh && <span className="mt-1.5 h-2 w-2 flex-none rounded-full bg-blue-500" aria-label="New" />}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-snug text-gray-600">{n.message}</p>
                      {n.createdAt?.seconds && (
                        <p className="mt-1 text-[11px] text-gray-400">{timeAgo(n.createdAt.seconds)}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {visibleCount < notifications.length && (
              <div className="border-t bg-slate-50 p-2 text-center">
                <button
                  onClick={(e) => { e.preventDefault(); setVisibleCount((p) => p + 10); }}
                  className="text-sm font-medium text-blue-600 hover:underline"
                >
                  Load more
                </button>
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
};

export default NotificationBell;