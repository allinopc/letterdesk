import type { SVGProps } from "react";

/** An open letter, with its folded edge forming the Letterdesk L. */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 40 40" fill="none" aria-hidden="true" {...props}>
      <path d="M10 6h14l7 7v21H10V6Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M24 6v8h7M16 13v14h10M16 20h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
