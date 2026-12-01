import type { SpaceCard } from "@/lib/space";
import { PrefetchLink as Link } from "@/app/(workspace)/PrefetchLink";
import { Avatar } from "../../TaskCard";
import type { Owner } from "./data";
import { SpaceGrid } from "./SpaceGrid";

// Level 1's Outreach (Abhishek, 1 Dec 2026): each person in Sales, one under
// another, with every market (Podcast, Doctors, any added later) and its
// boards. Then what's still to be given to one of them. `named`: each under
// their name (not on their own page, which has it as its title).
export function OwnerGrid({ groups, named, teamId, parentId, base, canBuild }: { groups: { owner: Owner; cards: SpaceCard[] }[]; named: boolean; teamId: string; parentId: string; base: string; canBuild: boolean }) {
  return groups.map(({ owner, cards }) => (
    <section key={owner.slug} aria-label={owner.name} className="mb-8">
      {named && (
        <h2 className="mb-3 text-base font-semibold tracking-tight">
          <Link href={`${base}/${owner.slug}`} className="inline-flex items-center gap-2.5 transition-colors hover:text-accent">
            {owner.id && <Avatar name={owner.name} size={24} presence={false} />}
            {owner.name}
          </Link>
        </h2>
      )}
      <SpaceGrid teamId={teamId} parentId={parentId} kind="portal" base={base} cards={cards} canBuild={canBuild} canAdd={false} />
    </section>
  ));
}
