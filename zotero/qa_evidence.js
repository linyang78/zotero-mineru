function qaEvidence(window, root, check) {
  const page = (key, number, text, formulas = []) => ({ key, title:'Motor study', page:number, text, formulas });
  const eq = 'T_e = \\frac{3}{2} p \\psi_m i_{q}';
  const pages = [
    page('AAAA1234', 1, '8极48槽永磁同步电机采用六次谐波电流注入法。变量与单位：i_q [A]，T_e [N·m]。'),
    page('AAAA1234', 2, '工况：转速 3000 r/min，负载 12 N·m。开关频率为 10 kHz。\n转矩脉动率定义为峰峰值与平均转矩之比。转矩脉动降低了 31.25%。\n$$' + eq + '$$', [eq]),
    page('BBBB1234', 3, 'The 12-slot, 10-pole PMSM uses rotor skewing. Load was 12 N m at 300 rad/s. Sampling frequency: 8 kHz.'),
    page('BBBB1234', 4, 'Torque ripple is defined as RMS torque deviation divided by mean torque. Torque ripple was reduced by 2.5 percentage points.'),
    page('CCCC1234', null, '永磁同步电机的转矩脉动抑制采用重复控制。降幅未报告。绕组损耗下降 10%。'),
    page('DDDD1234', 9, 'An induction motor reduced torque ripple by 99%.'),
    page('EEEE1234', 6, 'PMSM torque ripple decreased to 4.5%. The copper loss was reduced by 30%.'),
    page('FFFF1234', 8, 'IPMSM torque ripple was reduced by 125 mN·m.'),
  ];
  const query = '永磁同步电机转矩脉动抑制';
  const hits = searchEvidence(pages,query);
  const keys = hits.map(hit=>hit.key);
  check(keys.includes('AAAA1234') && keys.includes('BBBB1234') && keys.includes('CCCC1234') &&
    !keys.includes('DDDD1234'), 'EV01','中英文电机检索可跨页查证，排除不同电机类型');
  const answers = searchEvidence(pages,'永磁同步电机的转矩脉动降低了多少？','answer');
  const lookup = key => answers.find(hit=>hit.key===key)?.snippet;
  check(lookup('AAAA1234')?.includes('31.25%') && lookup('BBBB1234')?.includes('2.5 percentage points')
    && lookup('FFFF1234')?.includes('125 mN·m') && !lookup('DDDD1234') && !lookup('EEEE1234') && !lookup('CCCC1234'),
    'EV02','提取降幅只返回原文直接报告的量值，不错配损耗或终值');
  check([...hits,...answers].every(hit=>pages.some(p=>p.key===hit.key && p.page===hit.page &&
    p.text.slice(hit.start,hit.end)===hit.snippet)), 'EV03','命中和回答均可由文献键、页码与原文区间复核');
  const formulas = searchEvidence(pages,'\\psi_m i_q','formula');
  check(formulas.length===1 && formulas[0].snippet===eq && formulas[0].page===2
    && !searchEvidence(pages,'\\Psi_m','formula').length, 'EV04','检索容忍下标花括号和空格，保留原始公式及符号大小写');
  check(!searchEvidence(pages,'').length && !searchEvidence(pages,'missing[abc]*').length
    && !searchEvidence(pages,'quantum entanglement','answer').length, 'EV05','空检索、特殊字符和无依据问题不生成结果');
  const rows = compareEvidence(pages);
  const field = (key,id) => rows.find(r=>r.key===key)?.fields.find(f=>f.id===id);
  const value = (key,id) => field(key,id)?.value;
  check(rows.length===6 && rows.every(r=>r.fields.length===7) && /8极48槽/.test(value('AAAA1234','poles'))
    && /12-slot, 10-pole/.test(value('BBBB1234','poles')), 'EV06','同标题按附件键分组，极槽与槽极顺序保留原文');
  check(/谐波电流注入/.test(value('AAAA1234','method')) && /skew/.test(value('BBBB1234','method'))
    && /重复控制/.test(value('CCCC1234','method')), 'EV07','按文献对照方法与出处');
  check(value('AAAA1234','conditions').includes('3000 r/min') && value('BBBB1234','conditions').includes('300 rad/s')
    && value('AAAA1234','parameters').includes('10 kHz') && value('AAAA1234','variables').includes('N·m'),
    'EV08','保留转速、工况、变量单位与实验参数');
  check(value('AAAA1234','definition').includes('峰峰值') && value('BBBB1234','definition').includes('RMS')
    && field('BBBB1234','definition').page===4, 'EV09','矛盾指标定义逐篇保留，禁止无依据合并');
  check(value('AAAA1234','reduction').includes('31.25%') && value('BBBB1234','reduction').includes('2.5 percentage points')
    && value('FFFF1234','reduction').includes('125 mN·m') && value('EEEE1234','reduction')===''
    && value('CCCC1234','reduction')==='', 'EV10','百分比、百分点和绝对降幅不换算，未说明留空');
  check(rows.every(r=>r.fields.every(f=>!f.value ? !f.snippet && f.page===null :
    f.snippet.includes(f.value) && pages.some(p=>p.key===r.key && p.page===f.page && p.text.includes(f.snippet)))),
    'EV11','比较表每个非空字段均来自同一文献同一原始页面');
  check(hits.find(h=>h.key==='CCCC1234')?.page===null && value('CCCC1234','poles')===''
    && !searchEvidence(pages.filter(p=>p.key!=='AAAA1234'), 'i_q', 'formula').length,
    'EV12','未知页码不补造，删除文献后公式不再命中');
  const methods = searchEvidence(pages,'永磁同步电机采用什么方法抑制转矩脉动？','answer');
  check(methods.some(hit=>hit.page===1 && hit.snippet.includes('电流注入'))
    && methods.some(hit=>hit.page===3 && hit.snippet.includes('rotor skewing')),
    'EV13','方法提问优先返回原文方法句，允许主题和实验结果分布在不同页');
  const definitions = searchEvidence(pages,'How is PMSM torque ripple defined?','answer');
  check(definitions.length===2 && definitions.every(hit=>/RMS|峰峰值/.test(hit.snippet)),
    'EV14','双语定义提问保留互不相同的原文定义');
  const negative = [page('OTHER123', 1, 'PMSM torque ripple was not reduced by 15%. Voltage decreased by 10%.')];
  check(!searchEvidence(negative, 'PMSM torque ripple reduction', 'answer').length,
    'EV15','否定陈述与其他指标不能作为报告降幅');
}
