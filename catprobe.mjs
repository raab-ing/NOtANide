import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/Users/Raab/AppData/Roaming/NOtANide/notanide.db", {readOnly:true});
const rows = db.prepare("SELECT name,title,descr,cat FROM registry_cache").all();
const CAND = {
  ux:    /(figma|\bui\b|\bux\b|\bcss\b|tailwind|storybook|wireframe|mockup|prototype|design system|component librar|design|theme|sketch)/i,
  media: /(text.to.image|image gen|video gen|diffusion|\btts\b|text.to.speech|speech.to|transcri|midjourney|dall|stable diff|avatar|3d|blender|video edit)/i,
  obser: /(monitor|observab|metric|grafana|prometheus|sentry|datadog|tracing|opentelemetry|uptime|incident|alert|new relic|elastic|\blogs\b)/i,
  docs:  /(document|knowledge|wiki|arxiv|paper|scholar|citation|manual|\bdocs\b|library|reference|rfc|research|read.?me)/i,
  social:/(twitter|\bx\.com\b|linkedin|reddit|mastodon|instagram|tiktok|youtube|bluesky|social media|facebook|threads|pinterest)/i,
  iot:   /(\biot\b|home assistant|smart home|sensor|raspberry|arduino|zigbee|mqtt|robot|hardware|\bdevice|bluetooth|serial)/i,
  sci:   /(genom|protein|\bbio\b|chem|\blab\b|climate|nasa|space|physics|\bmath\b|scientific|molecul|drug|clinical)/i,
  game:  /(game|gaming|steam|minecraft|unity|unreal|chess|puzzle|play)/i,
  edu:   /(learn|course|tutorial|educat|teach|quiz|exam|school|student|lecture)/i,
  voice: /(voice|speech|\btts\b|\bstt\b|transcri|podcast|elevenlabs|whisper)/i,
  news:  /(news|rss|feed|press|article|headline|media monitor)/i,
  sys:   /(shell|terminal|\bos\b|system admin|process|windows|linux|\bmac\b|powershell|registry|clipboard|task schedul)/i,
  legal: /(legal|\blaw\b|complian|gdpr|contract|regulat|patent|dmca|license)/i,
  health:/(health|medical|fitness|doctor|patient|fhir|hospital|wellness|mental)/i,
  hr:    /(recruit|\bhr\b|hiring|job post|resume|\bcv\b|candidate|interview|employee)/i,
  food:  /(recipe|food|restaurant|meal|cook|nutrition|menu)/i,
  real:  /(real estate|property|zillow|mortgage|rental|housing)/i,
  memory:/(memory|memorize|recall|knowledge graph|second brain)/i,
  web3:  /(blockchain|ethereum|solana|web3|defi|nft|onchain|wallet)/i,
  mktg:  /(marketing|seo|sem|campaign|\bads\b|advertis|brand|content market|growth|outreach|lead gen)/i,
};
const counts = {}, byCat = {};
for (const k of Object.keys(CAND)) { counts[k]=0; byCat[k]={}; }
for (const r of rows) {
  const hay = (r.name+" "+(r.title||"")+" "+(r.descr||""));
  for (const [k,re] of Object.entries(CAND)) {
    if (re.test(hay)) { counts[k]++; byCat[k][r.cat]=(byCat[k][r.cat]||0)+1; }
  }
}
for (const [k,n] of Object.entries(counts).sort((a,b)=>b[1]-a[1])) {
  const top = Object.entries(byCat[k]).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([c,m])=>c+":"+m).join(" ");
  console.log(String(n).padStart(5), k.padEnd(7), top);
}
db.close();
