import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AssistantPanel } from "@/components/ai-assistant/AssistantPanel";
import { FarmReportPanel } from "@/components/FarmReportPanel";
import { PublishedLayoutPanel } from "@/components/PublishedLayoutPanel";
import { UserSidebar } from "@/components/UserSidebar";
import { verifyAccessToken } from "@/lib/api-auth";
import { getPublishedLayoutsByEmail } from "@/lib/published-layout";

export const instant = false;

export default async function Home() {
  await connection();
  const cookieStore = await cookies();
  const user = verifyAccessToken(cookieStore.get("access_token")?.value ?? "");

  if (!user) {
    redirect("/login");
  }

  const publishedLayouts = await getPublishedLayoutsByEmail(user.email);
  const farm = publishedLayouts?.farms[0] ?? null;
  const farmName = farm?.name ?? "No published farm";

  return (
    <main className="flex min-h-screen flex-1 bg-zinc-50 font-sans dark:bg-black">
      <div className="flex w-full flex-col lg:flex-row">
        <UserSidebar role={user.role} farmName={farmName} />
        <div className="min-w-0 flex-1 px-5 py-8 sm:px-8 lg:py-10 space-y-8">
          <PublishedLayoutPanel key={farm?.id ?? "none"} farm={farm} />
          <FarmReportPanel farm={farm} />
        </div>
      </div>
      <AssistantPanel farmName={farm?.name ?? null} />
    </main>
  );
}
