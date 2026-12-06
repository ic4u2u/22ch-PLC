import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 실행(dev) 또는 빌드(build) 시점의 한국 시간(KST)을 "YYYY-MM-DD HH:mm" 형식으로 반환
 */
function getKstBuildStamp() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());

  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: __dirname,
  serverExternalPackages: ["msedge-tts", "ws"],
  env: {
    // 클라이언트 번들에 빌드/실행 시점의 최신 일시를 자동 주입
    NEXT_PUBLIC_BUILD_STAMP: getKstBuildStamp(),
  },
};

export default nextConfig;
