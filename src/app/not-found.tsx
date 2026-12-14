import Link from "next/link"

export const metadata = {
  title: "Page not found · RealmLens",
}

export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-xl space-y-6 text-center">
        <p className="font-mono text-sm text-muted-foreground">404</p>
        <h1 className="text-2xl font-semibold">This page does not exist</h1>
        <p className="text-sm text-muted-foreground">
          RealmLens has no view here. Check the address, or start from a transaction hash.
        </p>
        <div className="flex items-center justify-center gap-3 text-sm">
          <Link href="/" className="underline underline-offset-4 text-primary hover:text-foreground">
            Home
          </Link>
          <span className="text-muted-foreground">·</span>
          <Link
            href="/trace/demoerr"
            className="underline underline-offset-4 text-primary hover:text-foreground"
          >
            Example local trace
          </Link>
        </div>
      </div>
    </div>
  )
}
