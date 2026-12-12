import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { Button, ScrollArea } from '@aspiralabs/ui'
import { Sidebar } from '@/components/sidebar'
import { ThemeToggle } from '@/components/theme-toggle'
import { firstSlug, navFor, uiVersion, VIEWS } from '@/lib/docs'

export function generateStaticParams() {
  return VIEWS.map((v) => ({ view: v.id }))
}

// Mirrors SAAS_BOILER's Page.Header (title, tab buttons) and the DocsView
// split (sidebar + scrolling main) from admin/design-system.
export default async function ViewLayout({ children, params }: { children: ReactNode; params: Promise<{ view: string }> }) {
  const { view } = await params
  const meta = VIEWS.find((v) => v.id === view)
  if (!meta) {
    notFound()
  }
  const nav = navFor(meta.id)

  // Two columns. The left one is the title cell over the sidebar, one element at
  // one width (--docs-rail), so its right border runs unbroken from the top of the
  // page to the bottom. The title cell's bottom border and the header's sit on the
  // same pixel row and meet at that right border.
  return (
    <div className="flex h-dvh bg-background text-foreground">
      <div className="flex w-(--docs-rail) shrink-0 flex-col border-r border-border">
        {/* Same h-16 and border-b as the header beside it, so the two bottom borders form one rule across the page and the title centres on the tabs' line. */}
        <div className="flex h-16 shrink-0 items-center border-b border-border pl-8">
          <h1 className="whitespace-nowrap text-2xl font-semibold text-foreground">Design System</h1>
        </div>
        <aside className="min-h-0 flex-1">
          <ScrollArea className="h-full" viewPortClassName="p-4">
            <Sidebar view={meta.id} nav={nav} />
          </ScrollArea>
        </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-border bg-background pr-8 pl-3">
          <div className="flex min-w-0 items-center gap-1">
            {VIEWS.map((v) => {
              const variant = v.id === meta.id && 'default' || 'ghost'
              return (
                <Button key={v.id} variant={variant} asChild>
                  <Link href={`/${v.id}/${firstSlug(v.id) ?? ''}`}>{v.label}</Link>
                </Button>
              )
            })}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="text-xs text-muted-foreground">@aspiralabs/ui {uiVersion()}</span>
            <ThemeToggle />
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-hidden">
          <ScrollArea className="h-full">
            <div className="mx-auto max-w-5xl px-10 py-16">{children}</div>
          </ScrollArea>
        </main>
      </div>
    </div>
  )
}
