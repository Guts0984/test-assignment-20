/** A stable colour per person, readable in light and dark. */
export const colorFor = (key: string): string => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 65% 38%)`;
};
