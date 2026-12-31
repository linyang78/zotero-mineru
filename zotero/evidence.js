// All excerpts come from the supplied page. No network, generated prose or inferred measurements.
const EVIDENCE_MOTOR = /永磁同步(?:电动机|电机)|\b(?:ipmsm|spmsm|pmsm)s?\b|\bpermanent[- ]magnet synchronous (?:machines?|motors?)\b/i;
const EVIDENCE_RIPPLE = /(?:转矩|扭矩)(?:脉动|波动|纹波)(?:率)?|\btorque[- ](?:ripple|pulsation|fluctuation)s?\b/i;
const EVIDENCE_REDUCE = /抑制|降幅|降低|减小|减弱|减少|下降|削弱|\b(?:reduc\w*|suppress\w*|decreas\w*|mitigat\w*|attenuat\w*|lowered|fell|drop\w*)\b/i;
const EVIDENCE_POLES = /(?:\d+\s*极\s*[/、，,\-]?\s*\d+\s*槽|\d+\s*槽\s*[/、，,\-]?\s*\d+\s*极)|\b\d+[- ]*poles?(?: pairs?)?[,/ -]+(?:and |with )?\d+[- ]*slots?\b|\b\d+[- ]*slots?[,/ -]+(?:and |with )?\d+[- ]*poles?(?: pairs?)?\b|\b(?:\d+p[- /]*\d+s|\d+s[- /]*\d+p)\b|(?:极槽|槽极)(?:配合|组合)?\s*[:：为]?\s*\d+\s*[/：:]\s*\d+/i;
const EVIDENCE_METHOD = /(?:[一二三四五六七八九十\d]+次)?谐波(?:电流|电压)?(?:注入|补偿)(?:法)?|(?:转子|定子|分段)?(?:斜槽|斜极)|模型预测(?:转矩|电流)?控制|(?:迭代学习|重复|直接转矩|谐振|滑模)控制|(?:电流|转矩)?前馈补偿|(?:磁极形状|极弧系数|转子结构)优化|\b(?:harmonic[- ](?:current[- ]|voltage[- ])?(?:injection|compensation)|(?:rotor |stator |slot |step[- ])?skew(?:ing|ed (?:slots|poles|rotor))?|(?:model predictive|direct torque|repetitive|iterative learning|sliding mode) (?:current |torque )?control|feed[- ]?forward compensation|current profiling|pole shaping|MPC|DTC)\b|(?:方法|策略|method|approach)\s*[:：]\s*[^，。；;]+/i;
const EVIDENCE_CONDITIONS = /\d\s*(?:r\s*\/\s*min|rpm|rad\s*\/\s*s|rad\s*s[-−]1|转\/分|%\s*(?:load|负载))|额定(?:负载|转速|工况)|空载|满载|\b(?:no[- ]load|full[- ]load|rated load|rated speed)\b|(?:负载|负荷|load|工况)[^。；;]{0,30}\d\s*(?:[mk]?N\s*[·⋅.]?\s*m|牛米|%|kW)/i;
const EVIDENCE_DEFINITION = /指标定义|脉动(?:率|系数)?(?:的)?定义|(?:峰峰值|峰谷差|峰值差|均方根).{0,30}(?:平均|额定)(?:转矩|扭矩)|(?:ripple|metric|index|coefficient).{0,24}\bdefined (?:as|by)\b|(?:peak[- ]to[- ]peak|RMS).{0,48}(?:mean|average|rated) torque|(?:T_?\{?(?:max|min)|T_\{?\\(?:max|min)).{0,70}T_?\{?(?:avg|av|mean|rated)/i;
const EVIDENCE_VARIABLES = /变量(?:与|和)?单位|符号(?:与|和)?单位|(?:变量|单位|variables? and units?)\s*[:：]|(?:[A-Za-zα-ωΑ-Ωψ](?:_?\{?[a-z0-9]+\}?)?)\s*[\[(（]\s*(?:[mkμµ]?A|[mk]?V|[mk]?N\s*[·⋅.]?\s*m|[mk]?W|[mk]?Hz|[mkμµ]?H|Ω|°C|Wb|rad(?:\/s)?|rpm|r\/min)\s*[\])）]/i;
const EVIDENCE_PARAMETERS = /实验参数|试验参数|测试参数|(?:采样|开关|载波|注入|控制)(?:频率|幅值|周期)|直流母线电压|绕组温度|(?:定子|相)电阻|(?:sampling|switching|injection|carrier|control) (?:frequency|rate|period|amplitude)|dc[- ]link voltage|winding temperature|(?:stator|phase) resistance|experimental parameters/i;

function* evidenceSentences(text) {
  let offset = 0;
  for (const boundary of text.matchAll(/[。！？!?]+[”’"]?|\.(?=\s|$)|\r?\n|$/g)) {
    const end = boundary.index + boundary[0].length;
    const raw = text.slice(offset, end);
    const snippet = raw.trim();
    if (snippet) {
      const start = offset + raw.indexOf(snippet);
      yield { snippet, start, end:start + snippet.length };
    }
    offset = end;
  }
}

function reportedReduction(sentence) {
  if (!EVIDENCE_RIPPLE.test(sentence) && !/^(?:相对|实测)?降幅/.test(sentence)) return '';
  if (/未(?:降低|下降|减少|减小)|\b(?:not|never)\s+(?:reduced|decreased|lowered)/i.test(sentence)) return '';
  const quantity = /(?:降幅|降低|减少|减小|下降|减弱|抑制率)\s*(?:了|为|达到|达)?\s*(?:约|近)?\s*[:：]?\s*|(?:reduced|decreased|lowered|fell|dropped)\s+by\s+|(?:reduction|decrease|drop)(?:\s+rate)?\s*(?:of|was|is|:)\s*/gi;
  for (const match of sentence.matchAll(quantity)) {
    const prefix = sentence.slice(0,match.index);
    if (/(?:损耗|效率|成本|温度|电压|振动|噪声|loss|temperature|voltage|efficiency|cost|vibration|noise)[^，,；;]{0,30}$/i.test(prefix)) continue;
    const amount = /^[+\-−]?\d+(?:[.,]\d+)?(?:[eE][+\-]?\d+)?\s*(?:个百分点|percentage points?|[%％]|[mk]?N\s*[·⋅.*-]?\s*mm?\b|牛[·⋅]?米)/i
      .exec(sentence.slice(match.index + match[0].length));
    if (amount) return amount[0];
  }
  return /(\d+(?:[.,]\d+)?\s*(?:percentage points?|%))\s+reduction in torque ripple/i.exec(sentence)?.[1] || '';
}

function evidenceFormula(text) {
  return text.trim().replace(/^\$+|\$+$/g,'').replace(/\\(?:left|right)\b/g,'')
    .replace(/\s+/g,'').replace(/([_^])\{([A-Za-z0-9]|\\[A-Za-z]+)\}/g,'$1$2');
}

function evidenceTerms(query) {
  const terms = [];
  let remaining = query.normalize('NFKC').toLowerCase();
  for (const pattern of [EVIDENCE_MOTOR, EVIDENCE_RIPPLE, EVIDENCE_REDUCE]) {
    if (!pattern.test(remaining)) continue;
    terms.push(line => pattern.test(line));
    remaining = remaining.replace(new RegExp(pattern.source,'gi'), ' ');
  }
  remaining = remaining.replace(/请问|多少|如何|什么|哪些|怎样|采用|使用|进行|方法|研究|效果|是否|的|了|为|是/g, ' ');
  for (const term of new Set(remaining.match(/[\p{L}\p{N}_]+(?:\.\d+)?/gu))) {
    if (/^(?:a|the|are|and|or|of|for|in|at|is|was|were|how|what|which|much|by|to|did|does|has|been|method|methods)$/.test(term)) continue;
    terms.push(line => line.includes(term));
  }
  return terms;
}

function evidenceQuestion(pages, query) {
  const targets = [
    ['definition', /定义方式|定义|指标含义|defined|definition/i],
    ['poles', /极槽(?:配合|组合)?|槽极(?:配合|组合)?|poles? and slots?/i],
    ['conditions', /工况|工作条件|operating conditions?/i],
    ['parameters', /实验参数|试验参数|experimental parameters?/i],
    ['variables', /变量(?:与|和)?单位|variables and units/i],
    ['method', /(?:什么|哪些|何种)?(?:方法|策略|技术)|如何|methods?|techniques?|strategies/i],
    ['reduction', /降幅|降低了?多少|下降了?多少|减少了?多少|reduction|reduced by how much/i]
  ];
  const target = targets.find(([, pattern]) => pattern.test(query));
  if (!target) return null;
  const [id, words] = target;
  const terms = evidenceTerms(query.replace(words, ' ').replace(EVIDENCE_MOTOR,' ')
    .replace(EVIDENCE_RIPPLE,' ').replace(EVIDENCE_REDUCE,' ').replace(/\b(?:used|use|measured|achieved|reported)\b/gi,' '));
  const hits = [];
  const groups = Map.groupBy(pages,p=>p.key);
  for (const {key,title,fields} of compareEvidence(pages)) {
    const group = groups.get(key);
    if ([EVIDENCE_MOTOR,EVIDENCE_RIPPLE].some(pattern => pattern.test(query) &&
        !group.some(p => pattern.test(p.text) || pattern.test(p.title)))) continue;
    const field = fields.find(f=>f.id===id);
    if (!field.value || !terms.every(test=>test((title+' '+field.snippet).normalize('NFKC').toLowerCase()))) continue;
    hits.push({key,title,...field,score:1});
  }
  return hits;
}

function searchEvidence(pages, query, mode = 'text') {
  if (!Array.isArray(pages) || typeof query !== 'string' || !query.trim() || !['text','formula','answer'].includes(mode)) return [];
  if (mode === 'answer') {
    const answer = evidenceQuestion(pages, query);
    if (answer) return answer;
  }
  const hits = [];
  const normalized = query.trim().normalize('NFKC').toLowerCase();
  const formula = evidenceFormula(query);
  const terms = evidenceTerms(query);
  const wantsAmount = mode === 'answer' && EVIDENCE_REDUCE.test(query) && /多少|降幅|百分比|how much|by how|percentage/i.test(query);
  const motors = new Set(pages.filter(p => EVIDENCE_MOTOR.test(p.title) || EVIDENCE_MOTOR.test(p.text)).map(p => p.key));
  for (const { key, title, page, text, formulas } of pages) {
    if (mode === 'formula') {
      if (!formula || !Array.isArray(formulas)) continue;
      let offset = 0;
      for (const [index, latex] of formulas.entries()) {
        if (typeof latex !== 'string') continue;
        const expression = evidenceFormula(latex);
        if (!expression.includes(formula)) continue;
        const at = text.indexOf(latex, offset);
        if (at >= 0) offset = at + latex.length;
        hits.push({ key, title, page, snippet:latex, latex, index, score:expression === formula ? 2 : 1,
          start:at < 0 ? null : at, end:at < 0 ? null : at + latex.length });
      }
      continue;
    }
    if (EVIDENCE_MOTOR.test(query) && !motors.has(key)) continue;
    const context = (title + ' ' + text).normalize('NFKC').toLowerCase() + (motors.has(key) ? ' pmsm' : '');
    const exact = context.includes(normalized);
    if (!exact && (!terms.length || !terms.every(test => test(context)))) continue;
    let best;
    for (const sentence of evidenceSentences(text)) {
      const line = sentence.snippet.normalize('NFKC').toLowerCase();
      const direct = line.includes(normalized);
      const matches = terms.filter(test => test(line)).length;
      if (!direct && !matches) continue;
      const reduction = reportedReduction(sentence.snippet);
      if (wantsAmount && !reduction) continue;
      if (mode === 'answer' && EVIDENCE_RIPPLE.test(query) && !EVIDENCE_RIPPLE.test(line)
          && !reduction && !EVIDENCE_METHOD.test(line)) continue;
      const score = (direct ? 4 : 0) + matches / Math.max(1,terms.length) + (reduction && EVIDENCE_REDUCE.test(query) ? 1 : 0);
      if (!best || best.score < score) best = { key, title, page, ...sentence, score };
    }
    if (best) hits.push(best);
  }
  return hits.sort((a,b) => b.score - a.score);
}

function compareEvidence(pages) {
  const fields = [
    ['poles',tr('极槽配合','Poles and slots'),EVIDENCE_POLES],
    ['method',tr('研究方法','Method'),EVIDENCE_METHOD],
    ['conditions',tr('工况','Operating conditions'),EVIDENCE_CONDITIONS],
    ['definition',tr('指标定义','Metric definition'),EVIDENCE_DEFINITION],
    ['reduction',tr('降幅','Reported reduction'),EVIDENCE_REDUCE],
    ['variables',tr('变量与单位','Variables and units'),EVIDENCE_VARIABLES],
    ['parameters',tr('实验参数','Test parameters'),EVIDENCE_PARAMETERS]
  ];
  const rows = [];
  for (const [key, group] of Map.groupBy(pages, p => p.key)) {
    const results = fields.map(([id,label]) => ({id,label,value:'',page:null,snippet:''}));
    for (const {page,text} of group) {
      for (const sentence of evidenceSentences(text)) {
        const {snippet} = sentence;
        for (const [i,[id,,pattern]] of fields.entries()) {
          if (results[i].value) continue;
          const match = pattern.exec(snippet);
          if (!match) continue;
          if (/未(?:给出|说明|提供|报告|测量|采用)|not (?:given|reported|specified|measured|provided|used)/i.test(snippet)) continue;
          if (id === 'parameters' && !/\d/.test(snippet)) continue;
          const value = id === 'reduction' ? reportedReduction(snippet)
            : id === 'poles' || id === 'method' ? match[0] : snippet;
          if (value) Object.assign(results[i], sentence, {value,page});
        }
      }
    }
    rows.push({key,title:group[0].title,fields:results});
  }
  return rows;
}
