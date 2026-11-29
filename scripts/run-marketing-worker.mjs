const destination = "https://conectamos.app/api/marketing-ia/worker";
const secret = process.env.MARKETING_WORKER_SECRET;
if (!secret || secret.length < 32) throw new Error("MARKETING_WORKER_SECRET is required");

const result = await fetch(destination, {
  method: "POST",
  headers: { Authorization: `Bearer ${secret}` },
  redirect: "error",
  signal: AbortSignal.timeout(270_000),
});
if (!result.ok) throw new Error(`Marketing worker failed (HTTP ${result.status})`);
const { status } = await result.json();
if (!["complete", "unconfigured"].includes(status)) throw new Error("Marketing worker did not confirm its status");
console.log(`Marketing worker: ${status}`);
