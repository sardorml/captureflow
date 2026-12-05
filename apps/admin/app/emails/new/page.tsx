import { listAudience } from "@captureflow/mail";
import { requirePermission } from "@/lib/guard";
import { getAdminEnv } from "@/lib/env";
import { PageHeader } from "../../_ui";
import { Composer } from "../_forms";
import { createCampaignAction } from "../actions";

// `?to=` comes from a user page's Email button; only a reachable member is
// preselected, so a stray or unsubscribed address falls back to a blank draft.
export default async function NewEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ to?: string | string[] }>;
}) {
  await requirePermission("mail.send");
  const env = await getAdminEnv();
  const members = env?.DB ? await listAudience(env.DB) : [];
  const { to } = await searchParams;
  const wanted = typeof to === "string" ? to.trim().toLowerCase() : "";
  const recipient = members.find(
    (m) => !m.unsubscribed && m.email.toLowerCase() === wanted,
  );
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="New email"
        description="Saved as a draft. You can test it before anyone else sees it."
        back={{ href: "/emails", label: "Emails" }}
      />
      <Composer
        action={createCampaignAction}
        submit="Save draft"
        members={members}
        initial={{
          subject: "",
          body: "",
          audience: recipient ? "selected" : "all",
          emails: recipient ? [recipient.email] : [],
        }}
      />
    </div>
  );
}
