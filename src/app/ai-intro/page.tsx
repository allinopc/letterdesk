import { notFound } from "next/navigation";

// Retired feature: old bookmarks must not start an AI workflow.
export default function RetiredIntroPage() {
  notFound();
}
