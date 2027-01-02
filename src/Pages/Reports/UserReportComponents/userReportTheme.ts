// Theme classes for UserReport. Keep full class names (no string building)
// so Tailwind can detect them at build time.

export interface UserReportTheme {
  page: string;          // page background
  border: string;        // card / divider borders
  sunken: string;        // stat boxes, tab track, table header
  rowHover: string;      // table row hover
  soft: string;          // soft chips, date strip, progress track
  softText: string;      // text on soft background
  primaryText: string;   // key figures, selected tab, links
  primaryBg: string;     // primary button, progress bar, card dot
  primaryHover: string;  // primary button hover
  ringFocus: string;     // focus ring on inputs
  ringVisible: string;   // focus-visible ring on buttons
  accentBg: string;      // 2nd progress bar, UPI dot
  lightBg: string;       // Cash dot
  strokePrimary: string; // donut / ring main arc
  strokeAccent: string;  // donut 2nd arc
  strokeLight: string;   // donut 3rd arc
  strokeTrack: string;   // ring track, empty donut
}

// Main SELLAR app
export const blueTheme: UserReportTheme = {
  page: 'bg-indigo-50',
  border: 'border-indigo-100',
  sunken: 'bg-slate-50',
  rowHover: 'hover:bg-slate-50',
  soft: 'bg-blue-100',
  softText: 'text-blue-700',
  primaryText: 'text-blue-600',
  primaryBg: 'bg-blue-600',
  primaryHover: 'hover:bg-blue-700',
  ringFocus: 'focus:ring-blue-600',
  ringVisible: 'focus-visible:ring-blue-600',
  accentBg: 'bg-blue-400',
  lightBg: 'bg-blue-300',
  strokePrimary: 'stroke-blue-600',
  strokeAccent: 'stroke-blue-400',
  strokeLight: 'stroke-blue-300',
  strokeTrack: 'stroke-blue-100',
};

// SELLAR Catalogue
export const orangeTheme: UserReportTheme = {
  page: 'bg-orange-50',
  border: 'border-orange-100',
  sunken: 'bg-orange-50',
  rowHover: 'hover:bg-orange-50',
  soft: 'bg-orange-100',
  softText: 'text-orange-800',
  primaryText: 'text-orange-700',
  primaryBg: 'bg-orange-700',
  primaryHover: 'hover:bg-orange-800',
  ringFocus: 'focus:ring-orange-700',
  ringVisible: 'focus-visible:ring-orange-700',
  accentBg: 'bg-orange-500',
  lightBg: 'bg-orange-300',
  strokePrimary: 'stroke-orange-700',
  strokeAccent: 'stroke-orange-500',
  strokeLight: 'stroke-orange-300',
  strokeTrack: 'stroke-orange-100',
};