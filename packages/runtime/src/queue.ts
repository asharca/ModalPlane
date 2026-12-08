import { Queue } from "bullmq";
export const QUEUE_NAME = "modalplane-tasks-v1";
export function redisConnection(urlString: string) {
  const url = new URL(urlString);
  if (!["redis:", "rediss:"].includes(url.protocol)) throw new Error("Invalid Redis URL");
  return {
    host: url.hostname, port: Number(url.port || "6379"),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || "0"),
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
  };
}
export function createQueue(url: string) {
  return new Queue(QUEUE_NAME, {
    connection: { ...redisConnection(url), maxRetriesPerRequest: 1 },
    defaultJobOptions: { attempts: 1, removeOnComplete: { count: 1000 }, removeOnFail: { count: 5000 } },
  });
}
