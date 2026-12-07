/**
 * 공용 환경변수(.env.local / .env) 로더
 * - 외부 패키지(dotenv) 없이 프로젝트 루트의 .env.local -> .env 순서로 읽어 process.env에 반영합니다.
 * - 배치 파일이나 쉘에서 이미 전달한 환경변수가 있으면 덮어쓰지 않고 우선 유지합니다.
 */
const fs = require("fs");
const path = require("path");

function parseEnvLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  const line = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
  const eqIdx = line.indexOf("=");
  if (eqIdx <= 0) return null;

  const key = line.slice(0, eqIdx).trim();
  let val = line.slice(eqIdx + 1).trim();

  // 앞뒤 따옴표(", ') 제거
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  }

  return { key, val };
}

function loadEnvFiles() {
  const rootDir = path.resolve(__dirname, "../..");
  const candidates = [".env.local", ".env"];

  for (const filename of candidates) {
    const filePath = path.join(rootDir, filename);
    if (!fs.existsSync(filePath)) continue;

    try {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const parsed = parseEnvLine(line);
        if (!parsed) continue;
        // 이미 상위 프로세스(배치 파일 등)에서 설정한 값이 있으면 덮어쓰지 않음
        if (process.env[parsed.key] === undefined || process.env[parsed.key] === "") {
          process.env[parsed.key] = parsed.val;
        }
      }
    } catch (err) {
      console.warn(`[ENV] ${filename} 읽기 경고:`, err.message);
    }
  }
}

module.exports = { loadEnvFiles };
