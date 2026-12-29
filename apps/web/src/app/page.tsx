import { Button } from "@/components/ui/button";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">EventFlow</h1>
        <p className="text-muted-foreground">
          Webhook ingestion with retries, dead letters and one-click replay.
          The live dashboard arrives in a later session.
        </p>
      </div>
      <div>
        <Button variant="outline" disabled>
          Dashboard coming soon
        </Button>
      </div>
    </main>
  );
}
