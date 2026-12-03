export default function AppLoading() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading dashboard"
      className="flex min-h-screen flex-1 bg-zinc-50 font-sans dark:bg-black"
    >
      <div className="flex w-full flex-col lg:flex-row">
        <aside className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r">
          <div className="space-y-4 px-5 py-6 lg:px-6 lg:py-8">
            <div className="h-10 w-36 animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800" />
            <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800/60" />
          </div>
        </aside>
        <div className="min-w-0 flex-1 space-y-6 px-5 py-8 sm:px-8 lg:py-10">
          <div className="h-4 w-28 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-9 w-56 animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((item) => (
              <div
                key={item}
                className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              />
            ))}
          </div>
          <div className="h-72 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
        </div>
      </div>
    </main>
  );
}
