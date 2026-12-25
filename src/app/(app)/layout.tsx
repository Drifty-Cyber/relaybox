import Link from "next/link";
import { requireToken } from "@/lib/session";
import { signOut } from "../(auth)/actions";

const links = [
  { href: "/sources", label: "Sources" },
  { href: "/events", label: "Events" },
  { href: "/dead-letters", label: "Dead letters" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireToken();

  return (
    <>
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-6 px-4 py-3">
          <Link href="/sources" className="text-base font-semibold tracking-tight">
            Relaybox
          </Link>
          <nav className="flex flex-1 gap-4 text-sm">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className="text-neutral-600 hover:underline dark:text-neutral-300">
                {l.label}
              </Link>
            ))}
          </nav>
          <form action={signOut}>
            <button type="submit" className="text-sm text-neutral-600 hover:underline dark:text-neutral-300">
              Log out
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-8">{children}</main>
    </>
  );
}
