import { SkillDetail } from "@/components/skills/SkillDetail";

export default async function SkillDetailPage({ params }: { params: Promise<{ skillId: string }> }) {
  const { skillId } = await params;
  return <SkillDetail key={skillId} skillId={skillId} />;
}
