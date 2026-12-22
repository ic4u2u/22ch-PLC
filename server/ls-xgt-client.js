/**
 * [파일 2] server/ls-xgt-client.js
 * 역할: 순수 Node.js net.Socket 기반 LS ELECTRIC XGT 전용 프로토콜 (Port 2004) 드라이버
 *
 * - readWords(startWordAddr = 100, wordCount = 24):
 *     Command 0x0054 (연속 읽기 요청), 데이터 타입 0x0014(연속 바이트 %MB),
 *     %MW100은 바이트 주소 %MB200과 동일하며 24워드 = 48바이트(48B)를 연속 수신
 * - writeSingleWord(wordAddr = 200, value = 1):
 *     Command 0x0058 (개별 쓰기 요청), 데이터 타입 0x0002(워드 %MW),
 *     %MW200 ~ %MW223 단일 워드에 0(OPEN) 또는 1(SHUTOFF) 기록
 */

const net = require("net");

function formatKstTimestamp() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return kst.toISOString().replace("T", " ").slice(0, 23);
}

class LsXgtClient {
  /**
   * @param {object} options
   * @param {string} options.host PLC IP 주소 (기본: 192.168.20.2)
   * @param {number} options.port XGT 전용 프로토콜 포트 (기본: 2004)
   * @param {number} options.timeoutMs 응답 대기 제한시간 (기본: 1500ms)
   */
  constructor(options = {}) {
    this.host = options.host || process.env.PLC_IP || "192.168.20.2";
    this.port = Number(options.port || process.env.PLC_XGT_PORT || 2004);
    this.timeoutMs = options.timeoutMs || 1500;
    this.socket = null;
    this.connected = false;
    this.invokeId = 1;
    this.lastPacket = null;
    // 단일 TCP 소켓 위에서 폴링·단발TX·밸브쓰기가 겹쳐 프레임이 섞이지 않도록 직렬화 큐 유지
    this._txChain = Promise.resolve();
  }

  /**
   * PLC XGT 서버(Port 2004)에 TCP 연결을 수립합니다.
   */
  connect() {
    if (this.connected && this.socket && !this.socket.destroyed) {
      return Promise.resolve();
    }

    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
      this.connected = false;
    }

    return new Promise((resolve, reject) => {
      const sock = new net.Socket();
      let settled = false;

      sock.setTimeout(this.timeoutMs);
      sock.setNoDelay(true); // Nagle 비활성화 -> 현장 RTT ~11ms 즉시 응답
      sock.setKeepAlive(true, 10000); // 반열림(Half-open) 좀비 소켓 조기 감지

      const failConnect = (err) => {
        this.connected = false;
        this.socket = null;
        try {
          sock.destroy();
        } catch {
          // ignore
        }
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      sock.once("connect", () => {
        sock.setTimeout(0); // 요청별 타이머는 sendAndReceive에서 엄격 관리
        this.socket = sock;
        this.connected = true;
        settled = true;
        resolve();
      });

      sock.once("timeout", () => {
        failConnect(new Error(`XGT TCP 연결 시간 초과 (${this.host}:${this.port}, ${this.timeoutMs}ms)`));
      });

      sock.once("error", (err) => {
        failConnect(err);
      });

      sock.once("close", () => {
        if (this.socket === sock) {
          this.socket = null;
          this.connected = false;
        }
      });

      sock.connect(this.port, this.host);
    });
  }

  /**
   * XGT Application Header (20 Bytes) 생성 헬퍼
   * @param {number} bodyLengthInstruction 명령어 본문 바이트 길이
   */
  buildHeader(bodyLengthInstruction) {
    const header = Buffer.alloc(20, 0);
    // Company ID: "LSIS-XGT" (8 bytes) + 2 bytes reserved (0x0000)
    header.write("LSIS-XGT", 0, "ascii");
    // PLC Info (2B): Client -> Server 요청 시 0x0000
    header.writeUInt16LE(0x0000, 10);
    // CPU Info (1B): XGK/XGB = 0xA0
    header.writeUInt8(0xa0, 12);
    // Source of Frame (1B): Client -> Server = 0x33
    header.writeUInt8(0x33, 13);
    // Invoke ID (2B)
    this.invokeId = (this.invokeId + 1) % 65535;
    header.writeUInt16LE(this.invokeId, 14);
    // Length (2B): Instruction body length
    header.writeUInt16LE(bodyLengthInstruction, 16);
    // FEnet Position (1B): 0x00
    header.writeUInt8(0x00, 18);
    // Reserved BCC (1B): 0x00
    header.writeUInt8(0x00, 19);
    return header;
  }

  /**
   * 패킷 송신 후 응답 프레임 수신 (직렬화 큐 + Invoke ID 검증 + TX/RX HEX 덤프 기록)
   * @param {Buffer} packet
   * @param {string} [opLabel]
   * @returns {Promise<Buffer>}
   */
  sendAndReceive(packet, opLabel = "XGT_FRAME", onTx = null) {
    const run = () => this._sendAndReceiveInternal(packet, opLabel, onTx);
    const next = this._txChain.then(run, run);
    this._txChain = next.catch(() => {});
    return next;
  }

  _sendAndReceiveInternal(packet, opLabel = "XGT_FRAME", onTx = null) {
    const expectedInvokeId = packet.length >= 16 ? packet.readUInt16LE(14) : null;
    const expectedCmd = packet.length >= 22 ? packet.readUInt16LE(20) + 1 : null; // 0x54->0x55, 0x58->0x59
    const txHex = packet
      .toString("hex")
      .toUpperCase()
      .replace(/(.{2})/g, "$1 ")
      .trim();
    const recordBase = {
      timestamp: formatKstTimestamp(),
      protocol: "XGT",
      op: opLabel,
      txHex,
      txBytes: packet.length,
      rxHex: "",
      rxBytes: 0,
      error: null,
    };
    this.lastPacket = recordBase;
    if (typeof onTx === "function") {
      try {
        onTx({ ...recordBase });
      } catch {
        // ignore callback errors
      }
    }

    return new Promise(async (resolve, reject) => {
      try {
        await this.connect();
      } catch (err) {
        this.lastPacket = { ...recordBase, error: err.message };
        return reject(err);
      }

      const activeSocket = this.socket;
      if (!activeSocket || activeSocket.destroyed) {
        const err = new Error("XGT TCP 소켓이 닫혀 있습니다.");
        this.lastPacket = { ...recordBase, error: err.message };
        return reject(err);
      }

      let chunks = [];
      let totalLen = 0;

      const resetSocket = () => {
        this.connected = false;
        if (this.socket === activeSocket) {
          this.socket = null;
        }
        try {
          activeSocket.destroy();
        } catch {
          // ignore
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        // 타임아웃 시 좀비 소켓·잔류 응답 바이트로 인한 다음 프레임 Invoke ID 뒤틀림 원천 차단
        resetSocket();
        const err = new Error(`XGT 응답 시간 초과 (${this.timeoutMs}ms)`);
        this.lastPacket = { ...recordBase, error: err.message };
        reject(err);
      }, this.timeoutMs);

      const onData = (chunk) => {
        chunks.push(chunk);
        totalLen += chunk.length;
        const buf = Buffer.concat(chunks, totalLen);

        if (buf.length >= 20) {
          const bodyLen = buf.readUInt16LE(16);
          if (buf.length >= 20 + bodyLen) {
            cleanup();
            const rxHex = buf
              .toString("hex")
              .toUpperCase()
              .replace(/(.{2})/g, "$1 ")
              .trim();

            if (buf.length < 28) {
              resetSocket();
              const err = new Error(`XGT 응답 프레임 길이 부족 (${buf.length}B)`);
              this.lastPacket = { ...recordBase, rxHex, rxBytes: buf.length, error: err.message };
              return reject(err);
            }

            const rxInvokeId = buf.readUInt16LE(14);
            if (expectedInvokeId !== null && rxInvokeId !== expectedInvokeId) {
              resetSocket();
              const err = new Error(`XGT Invoke ID 불일치 (기대: ${expectedInvokeId}, 수신: ${rxInvokeId})`);
              this.lastPacket = { ...recordBase, rxHex, rxBytes: buf.length, error: err.message };
              return reject(err);
            }

            const rxCmd = buf.readUInt16LE(20);
            if (expectedCmd !== null && rxCmd !== expectedCmd) {
              resetSocket();
              const err = new Error(`XGT 응답 Command 불일치 (기대: 0x${expectedCmd.toString(16)}, 수신: 0x${rxCmd.toString(16)})`);
              this.lastPacket = { ...recordBase, rxHex, rxBytes: buf.length, error: err.message };
              return reject(err);
            }

            this.lastPacket = {
              ...recordBase,
              rxHex,
              rxBytes: buf.length,
            };
            resolve(buf);
          }
        }
      };

      const onError = (err) => {
        cleanup();
        resetSocket();
        this.lastPacket = { ...recordBase, error: err.message };
        reject(err);
      };

      const onClose = () => {
        cleanup();
        this.connected = false;
        if (this.socket === activeSocket) {
          this.socket = null;
        }
        const err = new Error("XGT PLC 연결이 상대방에 의해 종료되었습니다.");
        this.lastPacket = { ...recordBase, error: err.message };
        reject(err);
      };

      const cleanup = () => {
        clearTimeout(timer);
        activeSocket.removeListener("data", onData);
        activeSocket.removeListener("error", onError);
        activeSocket.removeListener("close", onClose);
      };

      activeSocket.on("data", onData);
      activeSocket.once("error", onError);
      activeSocket.once("close", onClose);
      activeSocket.write(packet);
    });
  }

  /**
   * 연속 워드 읽기: Command 0x0054, DataType 0x0014 (연속 바이트 %MB 읽기)
   * %MW100은 바이트 오프셋 %MB200에 해당하며, wordCount * 2 바이트(22워드 = 44B)를 읽어
   * 16비트 부호 있는 정수(Int16) 배열로 변환합니다. (음수 단선값 -10 -> -1.0 bar 정확 반영)
   *
   * @param {number} startWordAddr 시작 워드 주소 (예: 100 -> %MW100 = %MB200)
   * @param {number} wordCount 읽을 워드 개수 (기본: 22 -> 44 Bytes)
   * @returns {Promise<number[]>}
   */
  async readWords(startWordAddr = 100, wordCount = 22, onTx = null) {
    const byteAddr = startWordAddr * 2; // %MW100 === %MB200
    const varName = `%MB${byteAddr}`;
    const varBuf = Buffer.from(varName, "ascii");
    const byteCount = wordCount * 2; // 22 words = 44 bytes

    // Instruction Body:
    // Command(2B: 0x0054) + DataType(2B: 0x0014 Continuous Byte) + Reserved(2B: 0x0000)
    // + BlockCount(2B: 0x0001) + VarNameLen(2B) + VarName(N) + DataCount(2B: byteCount)
    const bodyLen = 2 + 2 + 2 + 2 + 2 + varBuf.length + 2;
    const body = Buffer.alloc(bodyLen);
    let offset = 0;

    body.writeUInt16LE(0x0054, offset);
    offset += 2; // Command: Read Request
    body.writeUInt16LE(0x0014, offset);
    offset += 2; // Data Type: Continuous Byte
    body.writeUInt16LE(0x0000, offset);
    offset += 2; // Reserved
    body.writeUInt16LE(0x0001, offset);
    offset += 2; // Block Count: 1
    body.writeUInt16LE(varBuf.length, offset);
    offset += 2; // Variable Name Length
    varBuf.copy(body, offset);
    offset += varBuf.length; // "%MB200"
    body.writeUInt16LE(byteCount, offset); // 48 Bytes

    const header = this.buildHeader(bodyLen);
    const response = await this.sendAndReceive(
      Buffer.concat([header, body]),
      `READ %MW${startWordAddr}~%MW${startWordAddr + wordCount - 1} (${wordCount}W)`,
      onTx
    );

    // 응답 검증: Offset 20=Command(0x0055), Offset 26=ErrorState(2B)
    const errState = response.readUInt16LE(26);
    if (errState !== 0) {
      const errCode = response.length >= 30 ? response.readUInt16LE(28) : errState;
      throw new Error(`XGT Read Error: Code 0x${errCode.toString(16)}`);
    }

    // Offset 28=BlockCount(2B), Offset 30=DataByteCount(2B), Offset 32~=Data
    const dataByteCount = response.readUInt16LE(30);
    const words = [];
    for (let i = 0; i < dataByteCount && 32 + i + 1 < response.length; i += 2) {
      words.push(response.readInt16LE(32 + i));
    }
    return words;
  }

  /**
   * 단일 워드 쓰기: Command 0x0058, DataType 0x0002 (Word %MW)
   * %MW200 ~ %MW223 밸브 제어 영역에 0(OPEN) 또는 1(SHUTOFF)을 기록합니다.
   *
   * @param {number} wordAddr 워드 주소 (예: 200 -> %MW200)
   * @param {number} value 기록할 16비트 정수값 (0 또는 1)
   */
  async writeSingleWord(wordAddr = 200, value = 1) {
    const varName = `%MW${wordAddr}`;
    const varBuf = Buffer.from(varName, "ascii");

    // Instruction Body:
    // Command(2B: 0x0058) + DataType(2B: 0x0002 Word) + Reserved(2B: 0x0000)
    // + BlockCount(2B: 0x0001) + VarNameLen(2B) + VarName(N) + DataSize(2B: 0x0002) + Value(2B)
    const bodyLen = 2 + 2 + 2 + 2 + 2 + varBuf.length + 2 + 2;
    const body = Buffer.alloc(bodyLen);
    let offset = 0;

    body.writeUInt16LE(0x0058, offset);
    offset += 2; // Command: Write Request
    body.writeUInt16LE(0x0002, offset);
    offset += 2; // Data Type: Word
    body.writeUInt16LE(0x0000, offset);
    offset += 2; // Reserved
    body.writeUInt16LE(0x0001, offset);
    offset += 2; // Block Count: 1
    body.writeUInt16LE(varBuf.length, offset);
    offset += 2; // Variable Name Length
    varBuf.copy(body, offset);
    offset += varBuf.length; // "%MW200"
    body.writeUInt16LE(0x0002, offset);
    offset += 2; // Data Size: 2 Bytes
    body.writeUInt16LE(value & 0xffff, offset);

    const header = this.buildHeader(bodyLen);
    const response = await this.sendAndReceive(Buffer.concat([header, body]));

    const errState = response.readUInt16LE(26);
    if (errState !== 0) {
      const errCode = response.length >= 30 ? response.readUInt16LE(28) : errState;
      throw new Error(`XGT Write Error: Code 0x${errCode.toString(16)}`);
    }
    return true;
  }

  /**
   * 범용 연속 바이트 읽기: Command 0x0054, DataType 0x0014
   * (%MB200, %DB200, %MB0, %PB32 등 어떤 디바이스 영역이든 16비트 워드 배열로 반환)
   * @param {boolean} [signed=false] true면 부호 있는 16비트 정수(Int16LE, 압력용), false면 부호 없는 정수(UInt16LE, 비트워드용)
   */
  async readContinuousWords(varName, wordCount = 1, opLabel = null, onTx = null, signed = false) {
    const varBuf = Buffer.from(varName, "ascii");
    const byteCount = wordCount * 2;
    const bodyLen = 2 + 2 + 2 + 2 + 2 + varBuf.length + 2;
    const body = Buffer.alloc(bodyLen);
    let offset = 0;

    body.writeUInt16LE(0x0054, offset);
    offset += 2; // Command: Read Request
    body.writeUInt16LE(0x0014, offset);
    offset += 2; // Data Type: Continuous Byte
    body.writeUInt16LE(0x0000, offset);
    offset += 2; // Reserved
    body.writeUInt16LE(0x0001, offset);
    offset += 2; // Block Count: 1
    body.writeUInt16LE(varBuf.length, offset);
    offset += 2; // Variable Name Length
    varBuf.copy(body, offset);
    offset += varBuf.length;
    body.writeUInt16LE(byteCount, offset);

    const header = this.buildHeader(bodyLen);
    const response = await this.sendAndReceive(
      Buffer.concat([header, body]),
      opLabel || `READ ${varName} (${wordCount}W)`,
      onTx
    );

    const errState = response.readUInt16LE(26);
    if (errState !== 0) {
      const errCode = response.length >= 30 ? response.readUInt16LE(28) : errState;
      throw new Error(`XGT Read Error (${varName}): Code 0x${errCode.toString(16)}`);
    }

    const dataByteCount = response.readUInt16LE(30);
    const words = [];
    for (let i = 0; i < dataByteCount && 32 + i + 1 < response.length; i += 2) {
      words.push(signed ? response.readInt16LE(32 + i) : response.readUInt16LE(32 + i));
    }
    return words;
  }

  /**
   * D 디바이스 연속 워드 읽기 (현장 규격: D100~D121 = %DB200부터 44바이트, 부호 있는 정수 Int16)
   */
  async readDWords(startDAddr = 100, wordCount = 22, onTx = null) {
    return this.readContinuousWords(
      `%DB${startDAddr * 2}`,
      wordCount,
      `READ D${startDAddr}~D${startDAddr + wordCount - 1} (${wordCount}W)`,
      onTx,
      true
    );
  }

  /**
   * M 디바이스 연속 워드 읽기 (현장 규격: M0000~M003D = %MB0부터 8바이트)
   */
  async readMWords(startMWord = 0, wordCount = 4, onTx = null) {
    return this.readContinuousWords(
      `%MB${startMWord * 2}`,
      wordCount,
      `READ %MW${startMWord}~%MW${startMWord + wordCount - 1} (${wordCount}W)`,
      onTx
    );
  }

  /**
   * P 디바이스 워드 읽기 (현장 규격: P160~P16B = %PW16 = %PB32 1워드)
   */
  async readPWord(pWordAddr = 16, onTx = null) {
    const words = await this.readContinuousWords(
      `%PB${pWordAddr * 2}`,
      1,
      `READ %PW${pWordAddr} (1W)`,
      onTx
    );
    return words[0] ?? 0;
  }

  /**
   * 단일 비트 쓰기: Command 0x0058, DataType 0x0000 (Bit %PX / %MX)
   * @param {string} varName 예: "%PX256" 또는 "%MX2"
   * @param {boolean|number} bitVal 1(ON) 또는 0(OFF)
   */
  async writeSingleBit(varName, bitVal) {
    const varBuf = Buffer.from(varName, "ascii");
    const bodyLen = 2 + 2 + 2 + 2 + 2 + varBuf.length + 2 + 1;
    const body = Buffer.alloc(bodyLen);
    let offset = 0;

    body.writeUInt16LE(0x0058, offset);
    offset += 2; // Command: Write Request
    body.writeUInt16LE(0x0000, offset);
    offset += 2; // Data Type: Bit
    body.writeUInt16LE(0x0000, offset);
    offset += 2; // Reserved
    body.writeUInt16LE(0x0001, offset);
    offset += 2; // Block Count: 1
    body.writeUInt16LE(varBuf.length, offset);
    offset += 2;
    varBuf.copy(body, offset);
    offset += varBuf.length;
    body.writeUInt16LE(0x0001, offset);
    offset += 2; // Data Size: 1 Byte
    body.writeUInt8(bitVal ? 1 : 0, offset);

    const header = this.buildHeader(bodyLen);
    const response = await this.sendAndReceive(
      Buffer.concat([header, body]),
      `WRITE BIT ${varName}=${bitVal ? 1 : 0}`
    );

    const errState = response.readUInt16LE(26);
    if (errState !== 0) {
      const errCode = response.length >= 30 ? response.readUInt16LE(28) : errState;
      throw new Error(`XGT Bit Write Error (${varName}): Code 0x${errCode.toString(16)}`);
    }
    return true;
  }

  close() {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
      this.connected = false;
    }
  }
}

module.exports = { LsXgtClient };
