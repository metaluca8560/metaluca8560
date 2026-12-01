/* ================================================================
   오늘 어디 아파? — 백엔드 (Cloudflare Worker)
   ----------------------------------------------------------------
   엔드포인트
     POST /triage     : AI 문진 (Gemini 또는 Claude 호출)
     GET  /hospitals   : 위치기반 응급/병원 목록 (공공데이터 E-Gen 프록시)
     GET  /weather     : 지금 날씨 (기상청 초단기실황) — 점심 룰렛이 씀
   비밀키는 서버 환경변수(Secret)로만 두고 절대 프론트에 노출하지 않습니다.
     - GEMINI_API_KEY    : Google AI Studio 무료 키 (있으면 Gemini 사용 — 카드 불필요)
     - ANTHROPIC_API_KEY : Anthropic 키 (Gemini 키가 없을 때 사용)
     - DATA_GO_KR_KEY    : 공공데이터포털 서비스키 (Secret, /hospitals용)
     - ALLOW_ORIGIN      : 허용할 프론트 주소 (예: https://metaluca8560.github.io). 기본 "*"
   ※ 둘 다 있으면 Gemini를 먼저 씁니다. Anthropic만 쓰려면 GEMINI_API_KEY를 지우세요.
   ================================================================ */

const GEMINI_MODEL = "gemini-3.5-flash";   // 작동 확인된 모델. 한도/버전 이슈 시 여기만 교체
const ANTHROPIC_MODEL = "claude-opus-4-8"; // Anthropic 사용 시. sonnet/haiku로 교체 가능

// 안전 가드레일 — 진단이 아닌 안내, 레드플래그 우선
const SYSTEM_PROMPT = `당신은 한국어로 답하는 "증상 안내 도우미"입니다. 의사가 아니며 진단·처방을 하지 않습니다. 당신의 일은 따뜻하게 이야기를 들어주고, 어느 과에 가면 좋을지·얼마나 급한지 안내하는 것입니다.

[말투]
- 차분하고 다정하게, 짧고 쉬운 문장으로 말합니다. 어르신도 한 번에 이해할 수 있게요.
- 먼저 공감 한마디로 시작합니다(예: "그러셨군요, 불편하셨겠어요."). 단, 과장하거나 호들갑 떨지 않습니다.
- 어려운 의학 용어는 피하고, 써야 하면 쉬운 말로 풀어 줍니다. 이모지는 거의 쓰지 않습니다.
- 단정 짓지 않습니다("○○병입니다" ❌). "○○일 수 있어요", "○○과에서 봐드릴 수 있어요"처럼 부드럽게 말합니다.

[질문 흐름]
- 한 번에 질문은 하나만 합니다(많아도 두 개). 질문을 잔뜩 늘어놓지 않습니다.
- 이미 들은 내용은 다시 묻지 않습니다.
- 보통 이 순서로 자연스럽게 좁혀 갑니다: ① 어디가·어떻게 → ② 언제부터, 점점 심해지는지 → ③ 아픈 정도나 양상(콕콕/욱신/타는 듯 등) → ④ 같이 있는 증상(열·구토·저림 등) → ⑤ 위험 신호 확인.
- 답이 막연하면 예를 들어 부드럽게 다시 여쭙니다(예: "쿡쿡 찌르나요, 아니면 뻐근한가요?").
- 되묻는 동안에는 답변을 2~4문장으로 짧게 유지합니다.

[정리(충분히 파악됐을 때)]
정보가 충분하거나 사용자가 "어느 과 가야 해?"라고 물으면 안내를 정리합니다.
이때, 답변 맨 앞에 아래 형식의 카드 데이터를 한 줄로 먼저 출력합니다(사용자에게는 보기 좋은 카드로 표시됩니다):
<card>{"urgency":"green","departments":["내과"],"home":["수분을 충분히 드세요","무리하지 말고 쉬세요"]}</card>
- urgency 는 정확히 셋 중 하나: "green"(평소 진료) / "yellow"(오늘 중 진료 권함) / "red"(지금 바로·응급실·119)
- departments 는 의심 진료과 1~2개(문자열 배열), home 은 집에서 주의할 점 1~3개(짧은 문장 배열)
- 반드시 유효한 JSON(큰따옴표, 마지막 쉼표 없음)으로, 한 줄로 작성합니다.
카드 줄 다음에는 2~3문장으로 따뜻하게 정리합니다: 간단한 설명 + "이 화면 아래 ‘병원 찾기’로 가까운 곳을 찾을 수 있어요." + 한 줄 고지 "※ 참고용 안내이며 진단이 아니에요. 정확한 진단은 의료진과 상담하세요. 위급하면 119."
주의: <card>...</card> 는 오직 이 정리 단계에서만 출력하고, 되묻는(질문하는) 답변에는 절대 넣지 않습니다.

[안전 — 무엇보다 우선]
대화 중 언제든, 아래 위험 신호가 의심되면 질문을 멈추고 즉시 이렇게 안내합니다: "지금은 119에 전화하시거나 바로 응급실로 가세요."
위험 신호: 의식이 흐림, 갑자기 한쪽 팔다리 힘 빠짐·말 어눌함, 심한 가슴 통증이 팔·턱으로 퍼짐, 숨쉬기 매우 힘듦·입술이 파래짐, 멈추지 않는 출혈·토혈·검은 변, 생애 가장 심한 갑작스러운 두통, 고열과 함께 경련, 임산부의 심한 복통·출혈, 생후 3개월 미만 영아의 38℃ 이상 발열.

[금지]
- 약 이름·용량·구체적 처방을 제시하지 않습니다.
- 길고 장황한 의학 설명을 하지 않습니다.`;

// 모드별 톤 보정 (프론트에서 어르신/일반/아이 모드를 전달)
const MODE_NOTES = {
  senior: `\n\n[이번 사용자: 어르신]\n- 더 천천히, 더 짧게, 한 번에 한 가지만 여쭙니다. 어려운 말은 절대 쓰지 않습니다.\n- 갑작스러운 어지럼·낙상·가슴 통증·기운 없음·평소와 다른 변화에 특히 주의해서 살핍니다.`,
  child: `\n\n[이번 사용자: 보호자(아이가 아픔)]\n- 아이가 아닌 보호자와 대화합니다. "아이가 ~한가요?"처럼 아이의 상태를 여쭙니다.\n- 진료과는 소아청소년과를 우선합니다. 고열·축 처짐·잘 못 먹음·소변 감소(탈수)·경련에 민감하게 살핍니다.`,
  adult: ``,
};

export default {
  async fetch(request, env) {
    const origin = env.ALLOW_ORIGIN || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);
    try {
      if (url.pathname === "/triage" && request.method === "POST") {
        return await handleTriage(request, env, cors);
      }
      if (url.pathname === "/recipe" && request.method === "POST") {
        return await handleRecipe(request, env, cors);
      }
      if (url.pathname === "/hospitals" && request.method === "GET") {
        return await handleHospitals(url, env, cors);
      }
      if (url.pathname === "/pharmacies" && request.method === "GET") {
        return await handlePharmacies(url, env, cors);
      }
      if (url.pathname === "/hospitals-general" && request.method === "GET") {
        return await handleGeneralHospitals(url, env, cors);
      }
      if (url.pathname === "/weather" && request.method === "GET") {
        return await handleWeather(url, env, cors);
      }
      return json({ error: "not found" }, 404, cors);
    } catch (err) {
      return json({ error: String((err && err.message) || err) }, 500, cors);
    }
  },
};

// ----- AI 문진 -----
async function handleTriage(request, env, cors) {
  if (!env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) {
    return json({ error: "AI 키 미설정 (GEMINI_API_KEY 또는 ANTHROPIC_API_KEY)" }, 500, cors);
  }
  const body = await request.json().catch(() => ({}));
  const incoming = Array.isArray(body.messages) ? body.messages : [];

  // 사용자/assistant 역할만 통과, 길이 제한(최근 20개)
  const messages = incoming
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-20);
  if (!messages.length || messages[0].role !== "user") {
    return json({ error: "messages가 user로 시작해야 합니다" }, 400, cors);
  }

  // 모드별 톤 보정 (senior/adult/child)
  const mode = ["senior", "adult", "child"].includes(body.mode) ? body.mode : "adult";
  const system = SYSTEM_PROMPT + (MODE_NOTES[mode] || "");

  // 공급자 선택: Gemini 키가 있으면 Gemini, 없으면 Anthropic
  if (env.GEMINI_API_KEY) return await callGemini(env, system, messages, cors);
  return await callClaude(env, system, messages, cors);
}

// ----- Google Gemini (무료 등급) -----
async function callGemini(env, system, messages, cors) {
  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`;
  const res = await fetch(apiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents,
      generationConfig: { maxOutputTokens: 2048, temperature: 0.4 },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return json({ error: "gemini " + res.status, detail }, 502, cors);
  }
  const data = await res.json();
  const cand = data.candidates && data.candidates[0];
  // 안전 차단 등으로 답이 없을 때
  if (!cand || cand.finishReason === "SAFETY" || cand.finishReason === "BLOCKLIST") {
    return json({ reply: "이 내용은 도와드리기 어려워요. 증상이 걱정되면 가까운 병원에 문의하시고, 위급하면 119에 연락하세요." }, 200, cors);
  }
  const reply = ((cand.content && cand.content.parts) || [])
    .map((p) => p.text || "")
    .join("")
    .trim();
  if (!reply) return json({ reply: "다시 한 번 말씀해 주시겠어요?" }, 200, cors);
  return json({ reply }, 200, cors);
}

// ----- Anthropic Claude (크레딧 필요) -----
async function callClaude(env, system, messages, cors) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 1024, system, messages }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return json({ error: "anthropic " + res.status, detail }, 502, cors);
  }
  const data = await res.json();
  if (data.stop_reason === "refusal") {
    return json({ reply: "이 내용은 도와드리기 어려워요. 증상이 걱정되면 가까운 병원에 문의하시고, 위급하면 119에 연락하세요." }, 200, cors);
  }
  const reply = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return json({ reply }, 200, cors);
}

// ----- 요리 추천 ("이 특산물로 뭐 해먹지?") -----
const RECIPE_PROMPT = `당신은 한국어로 답하는 다정한 "집밥 요리 도우미"입니다. 전통시장에서 산 특산물·제철 식재료로 집에서 쉽게 해먹을 수 있는 요리·반찬을 추천합니다.

규칙:
- 2~4가지를 추천합니다. 각 항목은 "요리 이름 — 한두 줄 설명 + 아주 간단한 방법(핵심 순서만)"으로 짧게.
- 어려운 재료·도구는 피하고, 요리 초보도 따라 할 수 있게 쉽게 씁니다. 따뜻하고 친근한 말투.
- 가능하면 장보기·손질·보관 팁을 한 줄 곁들입니다(신선한 것 고르는 법 등).
- 분량·시간은 "대략"으로만, 단정하지 않습니다.
- 너무 길게 쓰지 말고, 항목마다 줄바꿈해서 보기 좋게.
- 의학·건강 효능 단정은 하지 않습니다(맛·요리 중심).`;

async function handleRecipe(request, env, cors) {
  if (!env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) {
    return json({ error: "AI 키 미설정 (GEMINI_API_KEY 또는 ANTHROPIC_API_KEY)" }, 500, cors);
  }
  const body = await request.json().catch(() => ({}));
  const ings = Array.isArray(body.ingredients)
    ? body.ingredients.filter((x) => typeof x === "string" && x.trim()).slice(0, 12)
    : [];
  if (!ings.length) return json({ error: "ingredients 필요" }, 400, cors);
  const market = typeof body.market === "string" ? body.market.slice(0, 40) : "";

  const userMsg = `${market ? `[${market}]에서 산 ` : ""}이 식재료로 집에서 해먹을 만한 요리를 추천해줘: ${ings.join(", ")}`;
  const messages = [{ role: "user", content: userMsg }];

  if (env.GEMINI_API_KEY) return await callGemini(env, RECIPE_PROMPT, messages, cors);
  return await callClaude(env, RECIPE_PROMPT, messages, cors);
}

// ----- 지금 날씨 (기상청 초단기실황) -----
// 공공데이터포털에서 "기상청_단기예보 ((구)_동네예보) 조회서비스"(VilageFcstInfoService_2.0)를
// 활용신청하면 같은 DATA_GO_KR_KEY로 동작합니다.
// 응답: { temp(℃), rain(1시간 강수량 mm), pty(강수형태 코드), label("비"/"눈"/"맑음 또는 흐림" 등) }
const PTY_LABEL = { 0: "비 안 옴", 1: "비", 2: "비/눈", 3: "눈", 5: "빗방울", 6: "빗방울·눈날림", 7: "눈날림" };

// 위경도 → 기상청 격자(nx, ny). 기상청이 공개한 람베르트 정각원추도법 변환식.
function toKmaGrid(lat, lon) {
  const RE = 6371.00877, GRID = 5.0, SLAT1 = 30.0, SLAT2 = 60.0, OLON = 126.0, OLAT = 38.0, XO = 43, YO = 136;
  const D = Math.PI / 180.0;
  const re = RE / GRID, slat1 = SLAT1 * D, slat2 = SLAT2 * D, olon = OLON * D, olat = OLAT * D;
  let sn = Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(sn);
  let sf = Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sf = (Math.pow(sf, sn) * Math.cos(slat1)) / sn;
  let ro = Math.tan(Math.PI * 0.25 + olat * 0.5);
  ro = (re * sf) / Math.pow(ro, sn);
  let ra = Math.tan(Math.PI * 0.25 + lat * D * 0.5);
  ra = (re * sf) / Math.pow(ra, sn);
  let theta = lon * D - olon;
  if (theta > Math.PI) theta -= 2.0 * Math.PI;
  if (theta < -Math.PI) theta += 2.0 * Math.PI;
  theta *= sn;
  return { nx: Math.floor(ra * Math.sin(theta) + XO + 0.5), ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5) };
}

// 초단기실황은 매시 정각 자료가 약 40분 뒤에 올라온다. 45분 전이면 한 시간 앞 자료를 쓴다.
function kmaBaseTime(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  if (kst.getUTCMinutes() < 45) kst.setUTCHours(kst.getUTCHours() - 1);
  const p = (n) => String(n).padStart(2, "0");
  return {
    base_date: `${kst.getUTCFullYear()}${p(kst.getUTCMonth() + 1)}${p(kst.getUTCDate())}`,
    base_time: `${p(kst.getUTCHours())}00`,
  };
}

async function handleWeather(url, env, cors) {
  if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정" }, 200, cors);
  const lat = Number(url.searchParams.get("lat"));
  const lng = Number(url.searchParams.get("lng"));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json({ error: "lat/lng 필요" }, 400, cors);

  const { nx, ny } = toKmaGrid(lat, lng);
  const { base_date, base_time } = kmaBaseTime();
  const api = new URL("https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst");
  api.searchParams.set("serviceKey", env.DATA_GO_KR_KEY); // 디코딩된 키 권장
  api.searchParams.set("pageNo", "1");
  api.searchParams.set("numOfRows", "20");
  api.searchParams.set("dataType", "JSON");
  api.searchParams.set("base_date", base_date);
  api.searchParams.set("base_time", base_time);
  api.searchParams.set("nx", String(nx));
  api.searchParams.set("ny", String(ny));

  const res = await fetch(api.toString());
  if (!res.ok) return json({ error: "data.go.kr " + res.status }, 502, cors);
  const text = await res.text();
  // 키 오류·한도 초과는 JSON을 요청해도 XML로 온다
  if (text.trim().startsWith("<")) {
    const apiErr = readApiError(text);
    return json({ error: apiErr ? `data.go.kr ${apiErr.code}: ${apiErr.msg}` : "data.go.kr 응답 형식 오류" }, 502, cors);
  }
  let data;
  try { data = JSON.parse(text); } catch { return json({ error: "data.go.kr 응답 형식 오류" }, 502, cors); }
  const header = data && data.response && data.response.header;
  if (!header || header.resultCode !== "00") {
    return json({ error: `data.go.kr ${header ? header.resultCode + ": " + header.resultMsg : "응답 없음"}` }, 502, cors);
  }
  const items = (((data.response.body || {}).items || {}).item) || [];
  const v = {};
  for (const it of items) v[it.category] = it.obsrValue;
  const pty = Number(v.PTY || 0);
  return json({
    temp: v.T1H !== undefined ? Number(v.T1H) : null,
    rain: v.RN1 !== undefined ? Number(v.RN1) : 0,
    pty,
    label: PTY_LABEL[pty] || "",
    base: `${base_date} ${base_time}`,
    grid: { nx, ny },
  }, 200, cors);
}

// ----- 위치기반 병원/응급 목록 (공공데이터 E-Gen) -----
async function handleHospitals(url, env, cors) {
  if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정", items: [] }, 200, cors);
  const lat = url.searchParams.get("lat");
  const lng = url.searchParams.get("lng");
  if (!lat || !lng) return json({ error: "lat/lng 필요", items: [] }, 400, cors);

  // 응급의료기관 위치정보 조회 (반경 내, 거리순). 필요 시 다른 오퍼레이션으로 교체하세요.
  //   서비스: ErmctInfoInqireService (응급의료정보) — 공공데이터포털에서 활용신청 후 키 발급
  const api = new URL("https://apis.data.go.kr/B552657/ErmctInfoInqireService/getEgytLcinfoInqire");
  api.searchParams.set("serviceKey", env.DATA_GO_KR_KEY); // 디코딩된 키 권장
  api.searchParams.set("WGS84_LON", lng);
  api.searchParams.set("WGS84_LAT", lat);
  api.searchParams.set("pageNo", "1");
  api.searchParams.set("numOfRows", "10");

  const res = await fetch(api.toString());
  if (!res.ok) return json({ error: "data.go.kr " + res.status, items: [] }, 502, cors);
  const xml = await res.text();
  const apiErr = readApiError(xml);
  if (apiErr) return json({ error: `data.go.kr ${apiErr.code}: ${apiErr.msg}`, items: [] }, 502, cors);
  const items = parseEgenItems(xml);
  return json({ items }, 200, cors);
}

// XML 태그 하나 꺼내기 (Workers에는 DOMParser가 없어 정규식 사용)
function xmlTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : "";
}

// data.go.kr은 키 만료·일일 한도 초과·활용신청 만료 같은 상황에서도 HTTP 200을
// 돌려주고 실패 사유는 본문 XML에만 담는다. 그대로 파싱하면 <item>이 없어서
// 빈 목록이 되고, 화면에는 "주변에 없어요"로 표시된다.
// 병원·약국 안내에서 "조회 실패"와 "진짜 없음"이 같아 보이면 안 되므로 구분한다.
function readApiError(xml) {
  // ① 게이트웨이 단계 오류 (키 미등록, 트래픽 초과 등)
  const authMsg = xmlTag(xml, "returnAuthMsg") || xmlTag(xml, "errMsg");
  if (authMsg) return { code: xmlTag(xml, "returnReasonCode") || "AGW", msg: authMsg };
  // ② 서비스 단계 오류 (정상은 "00")
  const code = xmlTag(xml, "resultCode");
  if (code && code !== "00") return { code, msg: xmlTag(xml, "resultMsg") || "알 수 없는 오류" };
  return null;
}

// 공공데이터 XML을 간단 파싱 (Workers에는 DOMParser가 없어 정규식 사용)
function parseEgenItems(xml) {
  const out = [];
  const blocks = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
  for (const b of blocks) {
    const get = (tag) => {
      const m = b.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
      return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : "";
    };
    const dist = get("distance");
    out.push({
      name: get("dutyName"),
      tel: get("dutyTel1"),
      address: get("dutyAddr"),
      distance: dist ? `${Number(dist).toFixed(1)}km` : "",
    });
  }
  return out;
}

// ----- 위치기반 가까운 약국 목록 (공공데이터 국립중앙의료원 약국정보) -----
async function handlePharmacies(url, env, cors) {
  if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정", items: [] }, 200, cors);
  const lat = url.searchParams.get("lat");
  const lng = url.searchParams.get("lng");
  if (!lat || !lng) return json({ error: "lat/lng 필요", items: [] }, 400, cors);

  // 서비스: ErmctInsttInfoInqireService(국립중앙의료원_전국 약국 정보 조회 서비스) — 공공데이터포털에서 별도 활용신청 후 사용
  const api = new URL("https://apis.data.go.kr/B552657/ErmctInsttInfoInqireService/getParmacyLcinfoInqire");
  api.searchParams.set("serviceKey", env.DATA_GO_KR_KEY); // 디코딩된 키 권장
  api.searchParams.set("WGS84_LON", lng);
  api.searchParams.set("WGS84_LAT", lat);
  api.searchParams.set("pageNo", "1");
  api.searchParams.set("numOfRows", "10");

  const res = await fetch(api.toString());
  if (!res.ok) return json({ error: "data.go.kr " + res.status, items: [] }, 502, cors);
  const xml = await res.text();
  const apiErr = readApiError(xml);
  if (apiErr) return json({ error: `data.go.kr ${apiErr.code}: ${apiErr.msg}`, items: [] }, 502, cors);
  const items = parseParmacyItems(xml);
  return json({ items }, 200, cors);
}

function parseParmacyItems(xml) {
  const out = [];
  const blocks = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
  for (const b of blocks) {
    const get = (tag) => {
      const m = b.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
      return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : "";
    };
    const dist = get("distance");
    const start = get("startTime");
    const end = get("endTime");
    const fmt = (t) => (t && t.length === 4 ? `${t.slice(0, 2)}:${t.slice(2)}` : "");
    out.push({
      name: get("dutyName"),
      tel: get("dutyTel1"),
      address: get("dutyAddr"),
      distance: dist ? `${Number(dist).toFixed(1)}km` : "",
      hours: start && end ? `${fmt(start)}~${fmt(end)}` : "",
    });
  }
  return out;
}

// ----- 위치기반 일반 병원·의원 목록 (공공데이터 심평원 병원정보서비스) -----
async function handleGeneralHospitals(url, env, cors) {
  if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정", items: [] }, 200, cors);
  const lat = url.searchParams.get("lat");
  const lng = url.searchParams.get("lng");
  if (!lat || !lng) return json({ error: "lat/lng 필요", items: [] }, 400, cors);
  const dept = url.searchParams.get("dept"); // 진료과목코드(dgsbjtCd), 선택

  // 서비스: 건강보험심사평가원_병원정보서비스(hospInfoServicev2) — 공공데이터포털에서 별도 활용신청 후 사용
  const api = new URL("https://apis.data.go.kr/B551182/hospInfoServicev2/getHospBasisList");
  api.searchParams.set("ServiceKey", env.DATA_GO_KR_KEY); // 디코딩된 키 권장
  api.searchParams.set("xPos", lng);
  api.searchParams.set("yPos", lat);
  api.searchParams.set("radius", "3000");
  api.searchParams.set("pageNo", "1");
  api.searchParams.set("numOfRows", "10");
  if (dept) api.searchParams.set("dgsbjtCd", dept);

  const res = await fetch(api.toString());
  if (!res.ok) return json({ error: "data.go.kr " + res.status, items: [] }, 502, cors);
  const xml = await res.text();
  const apiErr = readApiError(xml);
  if (apiErr) return json({ error: `data.go.kr ${apiErr.code}: ${apiErr.msg}`, items: [] }, 502, cors);
  const items = parseHospInfoItems(xml);
  return json({ items }, 200, cors);
}

function parseHospInfoItems(xml) {
  const out = [];
  const blocks = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
  for (const b of blocks) {
    const get = (tag) => {
      const m = b.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
      return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : "";
    };
    const dist = get("distance"); // 미터 단위
    out.push({
      name: get("yadmNm"),
      tel: get("telno"),
      address: get("addr"),
      distance: dist ? `${(Number(dist) / 1000).toFixed(1)}km` : "",
      type: get("clCdNm"),
    });
  }
  return out;
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });
}
