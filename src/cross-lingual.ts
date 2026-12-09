// Zero-LLM Cross-Lingual Academic Concept Bridge (Memory v5).
//
// Real campus sources (Moodle, Ed, Canvas) are overwhelmingly English, while students converse
// and query in Chinese, Japanese, Korean, English, or code-switched mixes. This module maps
// high-signal university concepts across languages + academic synonyms so:
//   1. `memory_search` matches cross-lingual & paraphrased queries (e.g. "FIT2004 闭卷考试" or
//      "cheat sheet" -> "FIT2004 final exam is closed book ... summary sheet").
//   2. `search_items` expands CJK/multilingual/synonym queries into safe SQLite FTS5 clauses
//      against English Moodle/Ed items.
//   3. `contentSimilarity` catches cross-lingual duplicate memories without collapsing distinct
//      same-course notes.

export interface ConceptRule {
  id: string;
  /** High-precision English regex triggers (word-bounded). */
  en: RegExp;
  /** Substring triggers for non-Latin scripts (ZH-Hans/Hant, JA, KO) and other languages. */
  nonEn: string[];
  /** Canonical English FTS5 terms used when expanding non-English/synonym queries for `items_fts`. */
  ftsEn: string[];
  /** Specificity weight (higher = narrower concept like cheatsheet/supplementary; lower = broad like assignment). */
  specificity?: number;
}

export const ACADEMIC_CONCEPTS: ConceptRule[] = [
  {
    id: "exam",
    en: /\b(final\s+exams?|e-?exams?|exams?|examinations?|finals?)\b/i,
    nonEn: ["期末", "考试", "考試", "大考", "终考", "終考", "試験", "最終試験", "テスト", "기말", "기말고사", "시험", "최종시험", "examen", "klausur", "ujian", "thi cuối kỳ"],
    ftsEn: ["exam", "final", "eexam"],
    specificity: 1.0,
  },
  {
    id: "midterm",
    en: /\b(mid-?sem(?:ester)?|mid-?terms?|in-?sem(?:ester)?\s+tests?|class\s+tests?)\b/i,
    nonEn: ["期中", "随堂测", "隨堂測", "中间考", "中間試験", "中間テスト", "중간고사", "중간시험"],
    ftsEn: ["mid-semester", "midterm", "in-sem", "class test"],
    specificity: 1.3,
  },
  {
    id: "supplementary",
    en: /\b(supplementary|supp\s+exam|deferred\s+exam|re-?sit)\b/i,
    nonEn: ["补考", "補考", "缓考", "緩考", "延期考试", "追試", "再試験", "보충시험", "재시험"],
    ftsEn: ["supplementary", "supp", "deferred"],
    specificity: 1.5,
  },
  {
    id: "closed_book",
    en: /\b(closed[- ]?book|no\s+notes\s+allowed|no\s+materials)\b/i,
    nonEn: ["闭卷", "閉卷", "持ち込み不可", "閉本", "클로즈드북", "오픈북 불가", "폐쇄형"],
    ftsEn: ["closed book", "closed-book"],
    specificity: 1.5,
  },
  {
    id: "open_book",
    en: /\b(open[- ]?book|bring\s+(?:printed|paper|written)\s+notes)\b/i,
    nonEn: ["开卷", "開卷", "持ち込み可", "開本", "오픈북", "교재 허용"],
    ftsEn: ["open book", "open-book"],
    specificity: 1.5,
  },
  {
    id: "cheatsheet",
    en: /\b(cheat[- ]?sheets?|summary[- ]?sheets?|crib[- ]?sheets?|formula[- ]?sheets?|reference[- ]?sheets?|a4\s+(?:double[- ]?sided|single[- ]?sided|sheet|page))\b/i,
    nonEn: ["小抄", "速查表", "备忘纸", "備忘紙", "摘要纸", "摘要紙", "公式表", "a4纸", "a4紙", "カンペ", "チートシート", "まとめシート", "要約シート", "치트시트", "요약지", "컨닝페이퍼", "요약노트"],
    ftsEn: ["summary sheet", "cheat sheet", "formula sheet", "a4"],
    specificity: 1.6,
  },
  {
    id: "calculator",
    en: /\b(calculators?)\b/i,
    nonEn: ["计算器", "計算器", "電卓", "計算機", "계산기"],
    ftsEn: ["calculator"],
    specificity: 1.4,
  },
  {
    id: "assignment",
    en: /\b(assignments?|assessments?|problem\s+sets?|coursework|homeworks?|applied\s+tasks?)\b/i,
    nonEn: ["作业", "作業", "大作业", "功课", "功課", "課題", "宿題", "レポート", "アサインメント", "과제", "숙제", "어사인먼트", "레포트", "tarea", "devoir", "tugas", "bài tập"],
    ftsEn: ["assignment", "assessment", "task"],
    specificity: 0.85,
  },
  {
    id: "submission",
    en: /\b(submissions?|submit(?:ted|ting|s)?|turn\s+in|hand\s+in|upload(?:ed|ing)?|knitted)\b/i,
    nonEn: ["提交", "上交", "交作业", "交作業", "上传", "上傳", "提出", "アップロード", "제출", "업로드", "abgabe"],
    ftsEn: ["submission", "submit", "upload"],
    specificity: 1.0,
  },
  {
    id: "format",
    en: /\b(formats?|formatting|pdf|word\s+docs?|r\s*markdown|latex|templates?|naming\s+convention|file\s+type)\b/i,
    nonEn: ["格式", "排版", "模板", "命名", "フォーマット", "形式", "テンプレート", "형식", "포맷", "양식", "템플릿"],
    ftsEn: ["format", "pdf", "template", "markdown", "latex"],
    specificity: 1.2,
  },
  {
    id: "deadline",
    en: /\b(deadlines?|due\s+dates?|due\s+on|due\s+(?:mon|tue|wed|thu|fri|sat|sun|next|this|today|tomorrow|\d)|cutoff)\b/i,
    nonEn: ["死线", "死線", "截止", "到期", "ddl", "締切", "締め切り", "期限", "デッドライン", "마감", "마감일", "데드라인", "제출기한", "plazo"],
    ftsEn: ["deadline", "due", "date"],
    specificity: 1.0,
  },
  {
    id: "extension",
    en: /\b(extensions?|extend(?:ed|ing)?|short\s+extension)\b/i,
    nonEn: ["延期", "推迟", "推遲", "展期", "延后", "延後", "晚交", "延長", "提出期限延長", "연장", "기한 연장", "연기", "prorogation"],
    ftsEn: ["extension", "extend", "late"],
    specificity: 1.4,
  },
  {
    id: "special_consideration",
    en: /\b(special\s+consideration|spec\s*con|medical\s+certificate)\b/i,
    nonEn: ["特殊考量", "特殊申请", "病假条", "病假條", "特別考慮", "病欠", "特別申請", "특별 고려", "특별고려", "병결"],
    ftsEn: ["special consideration", "extension", "deferred"],
    specificity: 1.5,
  },
  {
    id: "late_penalty",
    en: /\b(late\s+penalt(?:y|ies)|deduct(?:ed|ion|s)?|lose\s+\d+%|penalt(?:y|ies))\b/i,
    nonEn: ["迟交", "遲交", "扣分", "罚分", "罰分", "遅刻", "遅延ペナルティ", "減点", "지각 제출", "감점", "페널티"],
    ftsEn: ["late", "penalty", "deduct"],
    specificity: 1.3,
  },
  {
    id: "grade",
    en: /\b(grades?|graded|grading|marks?|marked|marking|scores?|scored|results?|gpa|wam|hd|distinction)\b/i,
    nonEn: ["成绩", "成績", "分数", "分數", "出分", "得分", "评分", "評分", "打分", "绩点", "績點", "挂科", "掛科", "点数", "採点", "評価", "グレード", "結果", "성적", "점수", "채점", "학점", "결과", "nota"],
    ftsEn: ["grade", "grades", "mark", "marks", "result", "results", "score"],
    specificity: 0.95,
  },
  {
    id: "remark",
    en: /\b(re-?marks?|re-?mark(?:ed|ing)?|re-?grade|grade\s+appeal|review\s+mark)\b/i,
    nonEn: ["重改", "复核", "複核", "申诉", "申訴", "要分", "查分", "再採点", "採点見直し", "재채점", "이의신청"],
    ftsEn: ["remark", "re-mark", "regrade", "appeal"],
    specificity: 1.5,
  },
  {
    id: "feedback",
    en: /\b(feedback|rubric|comments?\s+released)\b/i,
    nonEn: ["反馈", "反饋", "评语", "評語", "评分标准", "評分標準", "フィードバック", "ルーブリック", "피드백", "루브릭"],
    ftsEn: ["feedback", "rubric"],
    specificity: 1.2,
  },
  {
    id: "release",
    en: /\b(released?|available\s+now|published|posted)\b/i,
    nonEn: ["公布", "发布", "發布", "放出来", "公开", "公開", "공개", "발표"],
    ftsEn: ["released", "release", "available"],
    specificity: 0.9,
  },
  {
    id: "hurdle",
    en: /\b(hurdles?|pass\s+requirement|must\s+pass|not\s+examinable|don'?t\s+count)\b/i,
    nonEn: ["门槛", "門檻", "及格线", "及格線", "必过", "必過", "不算成绩", "不算總成績", "不算总成绩", "ハードル", "合格要件", "허들", "통과 기준"],
    ftsEn: ["hurdle", "pass", "requirement"],
    specificity: 1.4,
  },
  {
    id: "weighting",
    en: /\b(weight(?:ing|s)?|worth\s+\d+%|percentage\s+of\s+(?:final|total))\b/i,
    nonEn: ["权重", "權重", "占比", "佔比", "比重", "配点", "割合", "비중", "배점"],
    ftsEn: ["weighting", "weight", "worth"],
    specificity: 1.3,
  },
  {
    id: "quiz",
    en: /\b(quizzes|quiz)\b/i,
    nonEn: ["小测", "小測", "测验", "測驗", "クイズ", "小テスト", "퀴즈", "쪽지시험"],
    ftsEn: ["quiz", "quizzes"],
    specificity: 1.2,
  },
  {
    id: "interview",
    en: /\b(interviews?|viva|oral\s+(?:exam|test|assessment))\b/i,
    nonEn: ["面试", "面試", "答辩", "答辯", "口试", "口試", "面接", "インタビュー", "口頭試問", "면접", "인터뷰", "구술", "entrevista"],
    ftsEn: ["interview", "viva", "oral"],
    specificity: 1.4,
  },
  {
    id: "lab",
    en: /\b(labs?|laboratory|workshops?|practicals?|pracs?|applied\s+class)\b/i,
    nonEn: ["实验", "實驗", "上机", "上機", "工作坊", "实践课", "實踐課", "ラボ", "ワークショップ", "実習", "랩", "실험", "워크숍", "실습"],
    ftsEn: ["lab", "workshop", "applied", "practical"],
    specificity: 1.1,
  },
  {
    id: "tutorial",
    en: /\b(tutorials?|tutes?|seminars?)\b/i,
    nonEn: ["辅导课", "輔導課", "习题课", "習題課", "讨论课", "討論課", "チュートリアル", "演習", "ゼミ", "튜토리얼", "세미나"],
    ftsEn: ["tutorial", "tute", "applied"],
    specificity: 1.15,
  },
  {
    id: "lecture",
    en: /\b(lectures?|lec\b)\b/i,
    nonEn: ["讲座", "講座", "大课", "大課", "正课", "講義", "レクチャー", "강의", "수업"],
    ftsEn: ["lecture", "lectures"],
    specificity: 1.1,
  },
  {
    id: "recording",
    en: /\b(recordings?|recorded|echo360|panopto|watch\s+online)\b/i,
    nonEn: ["录播", "錄播", "回放", "录像", "錄像", "録画", "アーカイブ", "녹화", "다시보기"],
    ftsEn: ["recording", "recorded", "video"],
    specificity: 1.35,
  },
  {
    id: "consultation",
    en: /\b(consultations?|office[- ]?hours?|drop[- ]?in|help\s+desk)\b/i,
    nonEn: ["答疑", "咨询时间", "諮詢時間", "办公时间", "辦公時間", "相談時間", "オフィスアワー", "상담 시간", "상담", "오피스아워"],
    ftsEn: ["consultation", "office hours", "help"],
    specificity: 1.4,
  },
  {
    id: "study_partner",
    en: /\b(study[- ]?budd(?:y|ies)|study[- ]?partners?|tutorial\s+partners?|lab\s+partners?|teammates?|group\s+(?:members?|partners?|assignment|project)|studies?\s+(?:[a-z]{2,5}\d{3,4}[a-z]?\s+)?with\b)/i,
    nonEn: ["队友", "隊友", "搭档", "搭檔", "学习搭子", "學習搭子", "同伴", "伙伴", "夥伴", "小组作业", "小組作業", "一起学", "一起學", "パートナー", "バディ", "ペア", "チームメイト", "グループ課題", "파트너", "팀원", "스터디", "버디", "조원", "짝"],
    ftsEn: ["partner", "team", "group"],
    specificity: 1.35,
  },
  {
    id: "tutor",
    en: /\b(tutors?|teaching\s+assistants?|lecturers?|chief\s+examiners?|professors?|coordinators?|instructors?|staff)\b/i,
    nonEn: ["助教", "讲师", "講師", "教授", "导师", "導師", "老师", "老師", "主考官", "チューター", "先生", "担当教員", "튜터", "조교", "강사", "교수"],
    ftsEn: ["tutor", "lecturer", "staff", "chief examiner", "coordinator"],
    specificity: 1.1,
  },
  {
    id: "accommodation",
    en: /\b(dss|accommodations?|disabilit(?:y|ies)|extra\s+(?:\d+\s+min|time)|quiet\s+room|alternative\s+exam|accessibility)\b/i,
    nonEn: ["残疾", "殘疾", "特殊安排", "加时", "加時", "安静考场", "安靜考場", "无障碍", "無障礙", "特別配慮", "障害", "試験時間延長", "장애", "시험 편의", "추가 시간", "특별 배려"],
    ftsEn: ["dss", "accommodation", "extra time", "quiet room"],
    specificity: 1.55,
  },
  {
    id: "concise",
    en: /\b(concise|short\s+answers?|brief\s+(?:answers?|replies|responses?)|terse|no\s+fluff|straight\s+to\s+the\s+point)\b/i,
    nonEn: ["简短", "簡短", "简洁", "簡潔", "精简", "精簡", "直接给结论", "直接給結論", "别啰嗦", "別囉嗦", "簡潔", "短く", "端的に", "간결", "짧게", "핵심만"],
    ftsEn: ["concise", "short", "brief"],
    specificity: 1.45,
  },
  {
    id: "reply_style",
    en: /\b(repl(?:y|ies)|answers?|responses?|respond(?:ing)?|language\s+preference)\b/i,
    nonEn: ["回答", "回复", "回覆", "答复", "答覆", "返答", "回答スタイル", "답변", "응답"],
    ftsEn: ["reply", "answer", "response"],
    specificity: 0.9,
  },
  {
    id: "timetable",
    en: /\b(timetables?|clashes?|clash|schedules?|allocate\+|time\s+slot)\b/i,
    nonEn: ["课表", "課表", "时间表", "時間表", "冲突", "衝突", "撞课", "撞課", "時間割", "重複", "被り", "시간표", "겹침", "충돌"],
    ftsEn: ["timetable", "clash", "schedule", "allocate"],
    specificity: 1.35,
  },
  {
    id: "part_time",
    en: /\b(part[- ]?time|work\s+shifts?|working\s+(?:hours|evenings?)|shift\s+work|at\s+work|busy\s+at\s+work)\b/i,
    nonEn: ["兼职", "兼職", "打工", "上班", "排班", "バイト", "アルバイト", "シフト", "아르바이트", "알바", "근무"],
    ftsEn: ["part-time", "work", "shift"],
    specificity: 1.45,
  },
  {
    id: "attendance",
    en: /\b(attendance|check[- ]?ins?|roll\s+call|sign[- ]?in)\b/i,
    nonEn: ["出勤", "签到", "簽到", "点名", "點名", "考勤", "出席", "出欠", "출석", "출결"],
    ftsEn: ["attendance", "check-in"],
    specificity: 1.4,
  },
  {
    id: "revision",
    en: /\b(revisions?|revise|past[- ]?papers?|sample\s+(?:exam|test|questions?|paper)|mock\s+(?:exam|test)|exam[- ]?prep)\b/i,
    nonEn: ["复习", "複習", "备考", "備考", "往年题", "往年題", "真题", "真題", "样题", "樣題", "例题", "例題", "復習", "過去問", "試験対策", "サンプル", "복습", "기출", "시험 대비", "샘플"],
    ftsEn: ["revision", "sample", "past", "practice", "exam"],
    specificity: 1.3,
  },
  {
    id: "solution",
    en: /\b(solutions?|worked\s+solutions?|sample\s+answers?|model\s+answers?)\b/i,
    nonEn: ["答案", "解析", "参考答案", "參考答案", "解答", "解説", "풀이", "정답", "해설"],
    ftsEn: ["solution", "solutions", "answer"],
    specificity: 1.25,
  },
  {
    id: "practice",
    en: /\b(practice|exercises?|puzzles?|ungraded\s+practice|weekly\s+practice)\b/i,
    nonEn: ["练习", "練習", "练习题", "練習題", "习题", "習題", "練習問題", "연습", "연습문제"],
    ftsEn: ["practice", "exercise", "puzzle"],
    specificity: 1.15,
  },
  {
    id: "plagiarism",
    en: /\b(plagiarism|academic\s+integrity|collusion|turnitin|ai\s+policy|generative\s+ai)\b/i,
    nonEn: ["查重", "抄袭", "抄襲", "学术诚信", "學術誠信", "盗用", "剽窃", "剽竊", "표절", "부정행위"],
    ftsEn: ["plagiarism", "integrity", "collusion", "ai"],
    specificity: 1.4,
  },
  {
    id: "email",
    en: /\b(e-?mails?|emailed|emailing|inbox|contact(?:ed|ing)?)\b/i,
    nonEn: ["邮件", "郵件", "发邮件", "發郵件", "发信", "メール", "이메일", "메일"],
    ftsEn: ["email", "contact"],
    specificity: 1.1,
  },
  {
    id: "github_repo",
    en: /\b(git(?:hub|lab)?|repos?|repositor(?:y|ies)|commits?|push(?:ed|ing)?)\b/i,
    nonEn: ["代码库", "代碼庫", "仓库", "倉庫", "リポジトリ", "저장소"],
    ftsEn: ["git", "gitlab", "github", "repo"],
    specificity: 1.3,
  },
  {
    id: "database_sql",
    en: /\b(sql|databases?|erd|foreign\s+keys?|relational\s+schema|transactions?)\b/i,
    nonEn: ["数据库", "數據庫", "外键", "外鍵", "事务", "事務", "データベース", "데이터베이스"],
    ftsEn: ["sql", "database", "erd", "schema", "transaction"],
    specificity: 1.3,
  },
  {
    id: "normalization",
    en: /\b(normali[zs]ation|3nf|bcnf|candidate\s+keys?)\b/i,
    nonEn: ["范式", "範式", "候选键", "候選鍵", "正規化", "정규화"],
    ftsEn: ["normalization", "3nf", "bcnf"],
    specificity: 1.5,
  },
  {
    id: "algorithm",
    en: /\b(algorithms?|dynamic\s+programming|recurrence|graphs?|bellman-?ford|dijkstra|complexity|big-?o|induction|memo\s+table)\b/i,
    nonEn: ["算法", "演算法", "动态规划", "動態規劃", "递推", "遞推", "图论", "圖論", "复杂度", "複雜度", "アルゴリズム", "動的計画法", "알고리즘", "동적계획법"],
    ftsEn: ["algorithm", "dp", "graph", "complexity", "recurrence"],
    specificity: 1.3,
  },
  {
    id: "bonus",
    en: /\b(bonus|extra\s+credit|optional)\b/i,
    nonEn: ["加分", "额外分", "額外分", "选修", "可选", "可選", "ボーナス", "보너스", "가산점"],
    ftsEn: ["bonus", "optional", "extra"],
    specificity: 1.25,
  },
  {
    id: "clarification",
    en: /\b(clarifications?|errata|corrections?|typo|updated\s+spec)\b/i,
    nonEn: ["澄清", "说明", "說明", "勘误", "勘誤", "更正", "訂正", "補足", "정정", "안내"],
    ftsEn: ["clarification", "update", "correction"],
    specificity: 1.15,
  },
  {
    id: "meeting",
    en: /\b(meetings?|meet(?:ing|s)?\s+(?:every|on|at)|zoom|sync[- ]?up)\b/i,
    nonEn: ["开会", "開會", "碰头", "碰頭", "ミーティング", "会議", "회의", "미팅"],
    ftsEn: ["meeting", "zoom", "session"],
    specificity: 1.15,
  },
];

const CONCEPT_BY_ID = new Map(ACADEMIC_CONCEPTS.map((rule) => [rule.id, rule]));

const NON_LATIN_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/;
const BARE_UNIT_CODE_GLOBAL = /\b[A-Za-z]{2,5}\d{3,5}[A-Za-z]?\b/g;

export function hasNonLatinScript(text: string): boolean {
  return NON_LATIN_SCRIPT.test(text);
}

/** True when text has meaningful Latin words beyond bare course codes (e.g. FIT2004). */
export function hasLatinWords(text: string): boolean {
  const stripped = text.replace(BARE_UNIT_CODE_GLOBAL, " ");
  return /[A-Za-z]{2,}/.test(stripped);
}

/** Extracts canonical academic concept IDs from text in any supported language. */
export function extractConcepts(text: string): string[] {
  if (!text || text.trim().length === 0) return [];
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const rule of ACADEMIC_CONCEPTS) {
    if (rule.en.test(text)) {
      matched.push(rule.id);
      continue;
    }
    for (const phrase of rule.nonEn) {
      if (lower.includes(phrase)) {
        matched.push(rule.id);
        break;
      }
    }
  }
  return matched;
}

export function conceptSpecificity(id: string): number {
  return CONCEPT_BY_ID.get(id)?.specificity ?? 1.0;
}

function quoteFts(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

const FTS_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "this", "that", "are", "was", "were", "is", "am", "be",
  "has", "have", "had", "do", "does", "did", "not", "can", "could", "should", "would", "will",
  "what", "when", "where", "which", "who", "why", "how", "about", "into", "of", "in", "on", "at", "to", "a", "an",
]);

/**
 * Builds safe SQLite FTS5 MATCH queries to bridge non-English or synonym queries
 * to English Moodle/Ed items. Returns [] when no expansion applies.
 */
export function buildCrossLingualFtsQueries(rawQuery: string, options: { stripCourse?: string | null } = {}): string[] {
  let working = rawQuery.trim();
  if (!working) return [];
  if (options.stripCourse) {
    const escaped = options.stripCourse.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    working = working.replace(new RegExp(`\\b${escaped}\\b`, "gi"), " ").trim();
  }

  const concepts = extractConcepts(working);
  // Expand common campus shorthands (A1..A9 <-> Assignment 1..9, W1..W12 <-> Week 1..12) for FTS5.
  const shorthandGroups: string[] = [];
  const shorthandCovered = new Set<string>();
  for (const m of working.matchAll(/\ba([1-9])\b/gi)) {
    const token = m[0]!.toLowerCase();
    const num = m[1]!;
    shorthandCovered.add(token);
    shorthandGroups.push(`(${quoteFts(`a${num}`)} OR ${quoteFts(`assignment ${num}`)})`);
  }
  for (const m of working.matchAll(/\bassignment\s+([1-9])\b/gi)) {
    const num = m[1]!;
    shorthandCovered.add("assignment");
    shorthandCovered.add(num);
    shorthandGroups.push(`(${quoteFts(`assignment ${num}`)} OR ${quoteFts(`a${num}`)})`);
  }

  // Keep meaningful Latin terms NOT already explained by a matched concept or shorthand
  // so synonym queries like "cheat sheet" don't require literal "cheat" alongside "summary sheet".
  const matchedRules = concepts.map((id) => CONCEPT_BY_ID.get(id)!).filter(Boolean);
  const latinTerms = [...working.toLowerCase().matchAll(/[a-z0-9][a-z0-9_-]*/g)]
    .map((m) => m[0]!)
    .filter((w) => {
      if (w.length < 2 || FTS_STOPWORDS.has(w) || /^[a-z]{2,5}\d{3,5}[a-z]?$/.test(w)) return false;
      if (shorthandCovered.has(w)) return false;
      // Drop a Latin token if any matched concept's English regex matches it or its phrase in `working`.
      for (const rule of matchedRules) {
        if (rule.en.test(w)) return false;
        const phraseMatch = working.match(rule.en);
        if (phraseMatch && phraseMatch[0]!.toLowerCase().includes(w)) return false;
      }
      return true;
    });

  const uniqueLatin = [...new Set(latinTerms)];
  const uniqueShorthands = [...new Set(shorthandGroups)];
  if (concepts.length === 0 && uniqueShorthands.length === 0 && !(options.stripCourse && uniqueLatin.length > 0)) {
    return [];
  }

  // Sort concepts by specificity descending so narrow concepts (supplementary, cheatsheet, interview)
  // lead when building relaxed fallback queries.
  const orderedConcepts = [...concepts].sort((a, b) => conceptSpecificity(b) - conceptSpecificity(a));
  const conceptGroups = orderedConcepts
    .map((id) => CONCEPT_BY_ID.get(id)?.ftsEn ?? [])
    .filter((terms) => terms.length > 0)
    .map((terms) => `(${terms.map(quoteFts).join(" OR ")})`);

  const queries: string[] = [];

  // 1. Strict query: explicit AND between Latin terms, shorthand groups, and concept OR-groups.
  const strictParts = [...uniqueLatin.map(quoteFts), ...uniqueShorthands, ...conceptGroups];
  if (strictParts.length > 0) {
    queries.push(strictParts.join(" AND "));
  }

  // 2. Relaxed OR fallback ranked by BM25 when strict AND returns 0 rows.
  const allGroups = [...uniqueShorthands, ...conceptGroups];
  if (allGroups.length >= 2 || (uniqueLatin.length > 0 && allGroups.length >= 1)) {
    const orParts = [...uniqueLatin.map(quoteFts), ...allGroups.slice(0, 3)];
    const relaxed = orParts.join(" OR ");
    if (relaxed && !queries.includes(relaxed)) {
      queries.push(relaxed);
    }
  }

  return queries;
}
