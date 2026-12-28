import type { CSSProperties } from "react";

// Same look as the other platform admin pages (PlatformCustomersPage).
export const pageStyle: CSSProperties = { maxWidth: 1040, margin: "0 auto", padding: "1.5rem 1rem 2rem" };
export const titleStyle: CSSProperties = { fontSize: "1.3rem", fontWeight: 700, margin: 0, color: "var(--text)" };
export const descriptionStyle: CSSProperties = { color: "var(--text-muted)", fontSize: "0.85rem", margin: "0.25rem 0 0" };
export const sectionTitleStyle: CSSProperties = {
  fontSize: "1rem",
  fontWeight: 600,
  margin: "0 0 0.6rem",
  color: "var(--text)",
  display: "flex",
  alignItems: "center",
  gap: "0.4rem"
};
export const cardStyle: CSSProperties = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  padding: "0.9rem",
  marginBottom: "1rem"
};
export const errorBannerStyle: CSSProperties = {
  margin: "0 0 0.75rem",
  padding: "0.55rem 0.7rem",
  background: "#fdf2f2",
  border: "1px solid #f5c6c6",
  borderRadius: 6,
  fontSize: "0.82rem",
  color: "#c0392b"
};
export const noticeBannerStyle: CSSProperties = {
  margin: "0 0 1rem",
  padding: "0.6rem 0.75rem",
  background: "#fff8e6",
  border: "1px solid #f3dca0",
  borderRadius: 6,
  fontSize: "0.83rem",
  color: "#7a5a00"
};
export const okBannerStyle: CSSProperties = {
  ...noticeBannerStyle,
  background: "#e8f8ef",
  border: "1px solid #bfe9cf",
  color: "#1f7a42"
};
export const mutedTextStyle: CSSProperties = { margin: "0.25rem 0", color: "var(--text-muted)", fontSize: "0.85rem" };
export const tableStyle: CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: "0.83rem" };
export const thStyle: CSSProperties = {
  textAlign: "left",
  borderBottom: "1px solid var(--border)",
  color: "var(--text-muted)",
  fontWeight: 600,
  padding: "0.45rem"
};
export const tdStyle: CSSProperties = {
  borderBottom: "1px solid var(--border)",
  color: "var(--text)",
  padding: "0.45rem",
  verticalAlign: "middle"
};
export const inputStyle: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "0.5rem 0.6rem",
  border: "1px solid var(--border)",
  borderRadius: 6,
  fontSize: "0.9rem",
  background: "var(--surface)",
  color: "var(--text)",
  fontFamily: "inherit"
};
export const primaryButtonStyle: CSSProperties = {
  padding: "0.45rem 0.85rem",
  background: "var(--brand)",
  color: "#fff",
  border: "none",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: "0.85rem",
  fontWeight: 600
};
export const dangerButtonStyle: CSSProperties = { ...primaryButtonStyle, background: "#b42318" };
export const secondaryButtonStyle: CSSProperties = {
  padding: "0.38rem 0.7rem",
  background: "var(--surface)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: "0.8rem",
  fontWeight: 500
};
export const disabledStyle: CSSProperties = { opacity: 0.5, cursor: "not-allowed" };

export function pillStyle(kind: "on" | "off" | "soon"): CSSProperties {
  const palette = {
    on: { background: "#e8f8ef", color: "#1f7a42", border: "1px solid #bfe9cf" },
    off: { background: "var(--surface-soft)", color: "var(--text-muted)", border: "1px solid var(--border)" },
    soon: { background: "#eef2ff", color: "#3730a3", border: "1px solid #c7d2fe" }
  }[kind];
  return {
    display: "inline-block",
    borderRadius: 999,
    padding: "0.1rem 0.5rem",
    fontSize: "0.74rem",
    fontWeight: 600,
    whiteSpace: "nowrap",
    ...palette
  };
}
