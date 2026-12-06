"use client";
import { useParams, useRouter } from "next/navigation";
import { TaskDetail } from "@/components/task-detail";
export default function TaskDetailPage() {
  const { id } = useParams<{ id: string }>(), router = useRouter();
  return <TaskDetail key={id} id={id} onClose={() => router.push("/tasks")} />;
}
