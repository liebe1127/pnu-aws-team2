// 선 아이콘 (이모지 대신 SVG). 크기·색은 부모 글자색을 따른다.
type P = { size?: number };
const S = ({ size = 18, children }: P & { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

export const IconBrief = (p: P) => (
  <S {...p}><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4h6v3H9zM9 11h6M9 15h4" /></S>
);
export const IconBoard = (p: P) => (
  <S {...p}><path d="M5 20V10M11 20V4M17 20v-7" /></S>
);
export const IconBookmark = (p: P) => (
  <S {...p}><path d="M7 4h10v16l-5-3.5L7 20z" /></S>
);
export const IconInfo = (p: P) => (
  <S {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.5" /></S>
);
export const IconSearch = (p: P) => (
  <S {...p}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></S>
);
export const IconStore = (p: P) => (
  <S {...p}><path d="M4 9l1.5-4h13L20 9M4 9h16v2a3 3 0 0 1-5.3 1.9A3 3 0 0 1 12 14a3 3 0 0 1-2.7-1.1A3 3 0 0 1 4 11zM5.5 14v6h13v-6" /></S>
);
export const IconTrain = (p: P) => (
  <S {...p}><rect x="6" y="3" width="12" height="14" rx="3" /><path d="M6 10h12M9 21l1.5-4M15 21l-1.5-4M9 14h.01M15 14h.01" /></S>
);
export const IconBolt = (p: P) => (
  <S {...p}><path d="M13 3L5 14h6l-1 7 8-11h-6z" /></S>
);
export const IconWarn = (p: P) => (
  <S {...p}><path d="M12 4l9 16H3zM12 10v4M12 17v.5" /></S>
);
export const IconTrash = (p: P) => (
  <S {...p}><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" /></S>
);
export const IconDb = (p: P) => (
  <S {...p}><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" /></S>
);
