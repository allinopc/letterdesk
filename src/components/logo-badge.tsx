import { BrandMark } from "@/components/brand-mark";
import { cn } from "@/lib/utils";

export function LogoBadge({ className }: { className?: string }) {
  return (
    <span className={cn("brand-badge", className)} aria-hidden="true">
      <BrandMark className="h-full w-full" />
    </span>
  );
}
