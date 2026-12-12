// More of each unit's Ed forum: the everyday questions that fill a real board between the big
// announcements (study groups, tooling, lecture questions, past papers, admin). Made up like the
// rest of the demo semester (src/demo/semester.ts); no real person or post appears.

import type { By, DemoPost, Thread } from "./semester";

const a = (by: By, h: number, text: string, more: Partial<DemoPost> = {}): DemoPost => ({ kind: "answer", by, h, text, ...more });
const c = (by: By, h: number, text: string, more: Partial<DemoPost> = {}): DemoPost => ({ kind: "comment", by, h, text, ...more });

// A student's question with staff (or classmate) replies.
const q = (id: number, unit: number, daysAgo: number, by: By, category: string, title: string, body: string, posts: DemoPost[] = [], more: Partial<Thread> = {}): Thread => ({
  id,
  unit,
  title,
  daysAgo,
  role: "student",
  by,
  type: "question",
  category,
  body,
  posts,
  ...more,
});

// A staff post.
const s = (id: number, unit: number, daysAgo: number, by: "admin" | "tutor" | "tutor2", category: string, title: string, body: string, posts: DemoPost[] = [], more: Partial<Thread> = {}): Thread => ({
  id,
  unit,
  title,
  daysAgo,
  role: by === "admin" ? "admin" : "tutor",
  by,
  type: "announcement",
  category,
  body,
  posts,
  ...more,
});

// A student's post that is not a question (study groups, resources, social).
const p = (id: number, unit: number, daysAgo: number, by: By, category: string, title: string, body: string, posts: DemoPost[] = [], more: Partial<Thread> = {}): Thread => ({
  id,
  unit,
  title,
  daysAgo,
  role: "student",
  by,
  type: "post",
  category,
  body,
  posts,
  ...more,
});

export const MORE_THREADS: Thread[] = [
  // ---------------------------------------------------------------- FIT2004
  q(9131, 0, 69, "Ivy Chen", "General", "Recommended textbook edition?", "Is the 3rd edition of CLRS fine or do we need the 4th?", [a("tutor", 4, "Either. Chapter numbers differ a little; the reading list on Moodle gives both.", { endorsed: true })]),
  p(9132, 0, 68, "Leo Rossi", "Social", "Study group for FIT2004, Clayton, Tuesday evenings", "Starting a study group in the Matheson library, Tuesdays 6–8pm. Comment if you want in.", [c("Mei Wong", 3, "I'm in!"), c("Daniel Park", 5, "Me too. Can we also do a Zoom option?"), c("Leo Rossi", 6, "Sure, I'll post a link each week.")], { votes: 9 }),
  q(9133, 0, 63, "anon", "Lectures", "Week 2: why is merge sort's space O(n)?", "Isn't the recursion depth only log n?", [a("tutor2", 6, "The depth is O(log n), but each merge needs an O(n) buffer. The buffer dominates.", { endorsed: true })]),
  q(9134, 0, 61, "Ethan Brooks", "Applied sessions", "Missed my week 2 applied: can I do the quiz later?", "I was sick on Wednesday.", [a("tutor", 3, "Apply for special consideration with a medical certificate; the quiz is then excluded from your best 8.", { endorsed: true })]),
  q(9135, 0, 57, "anon", "Lectures", "Radix sort: why base n?", "Choosing base n makes it O(n) for numbers up to n^k. Why not a bigger base?", [a("admin", 8, "A bigger base makes each counting sort pass cost more than it saves in passes. Base n is the sweet spot when values go up to a polynomial in n.", { endorsed: true, votes: 4 })]),
  q(9136, 0, 55, "Aisha Bello", "Assignments", "A1: is recursion depth a problem for big graphs?", "Python's default recursion limit is 1000. Should our DFS be iterative?", [a("tutor", 2, "Yes, write it iteratively. The large tests have paths longer than 1000.", { endorsed: true, votes: 6 })], { subcategory: "A1" }),
  q(9137, 0, 48, "Omar Farouk", "Assignments", "A1 Q3: tie-breaking between equal paths", "If two shortest paths have the same length, which one should we return?", [a("tutor2", 5, "Any of them. The tests accept every shortest path.", { endorsed: true })], { subcategory: "A1" }),
  q(9138, 0, 44, "anon", "Quizzes", "Quiz 4 Q6 explanation?", "Why is the answer Θ(n log n) and not Θ(n)?", [a("tutor", 9, "Building the heap is Θ(n), but the question then pops every element, which is n pops at Θ(log n) each.", { endorsed: true })], { subcategory: "Quiz 4" }),
  q(9139, 0, 40, "Kenji Mori", "Assignments", "A1 submission: one file or a zip?", "The spec mentions a single file but I have helper modules.", [a("admin", 3, "Put everything in assignment1.py. The autograder imports only that file.", { endorsed: true })], { subcategory: "A1" }),
  s(9140, 0, 36, "admin", "Announcements", "A1 marks timeline", "Marking for A1 is under way. Expect results by the end of week 7, before A2 is due.", [c("anon", 4, "Will we get the test cases we failed?"), c("admin", 6, "Yes, the feedback lists each failed test case by name.")]),
  q(9141, 0, 33, "Grace O'Neill", "Lectures", "Week 5: union-find path compression", "With path compression and union by rank, is it really O(α(n)) per operation in Python too?", [a("tutor2", 7, "The analysis is the same in any language. The constants in Python are just bigger.", { endorsed: true })]),
  p(9142, 0, 31, "Noah Kim", "Resources", "Visualiser for Dijkstra and Prim I found useful", "This helped me see when vertices get finalised: search for \"graph algorithm visualiser\" from the University of San Francisco, it is free.", [c("tutor", 5, "Good find, thanks for sharing."), c("Hana Sato", 8, "This is great.")], { votes: 12 }),
  q(9143, 0, 25, "anon", "Lectures", "Is Bellman-Ford examinable in full?", "Or only the idea?", [a("admin", 10, "Fully examinable, including why |V| - 1 rounds are enough.", { endorsed: true })]),
  q(9144, 0, 22, "Sofia Petrova", "Assignments", "A2 Q1: can items be used more than once?", "The spec says 'a collection of items'.", [a("tutor", 4, "Each item at most once. It's 0/1 knapsack with a twist.", { endorsed: true, votes: 5 })], { subcategory: "A2" }),
  q(9145, 0, 20, "Jack Turner", "Assignments", "A2 Q2: does the toll apply at the start city?", "We start in city s. Do we pay its toll?", [a("tutor2", 3, "No toll for the start city, but you pay it if you come back to it later.", { endorsed: true })], { subcategory: "A2" }),
  q(9146, 0, 14, "anon", "Assignments", "A2: what's the input size for the big test?", "I want to know if O(n²) will time out.", [a("tutor", 6, "Up to 10⁵ vertices. O(n²) will time out on the hidden tests.", { endorsed: true, votes: 7 })], { subcategory: "A2" }),
  q(9147, 0, 11, "Ravi Iyer", "Quizzes", "Quiz 8 is Thursday or Friday?", "Moodle says closes Friday but the slides said Thursday.", [a("tutor2", 1, "Moodle is right: it closes Friday 23:55 for the online cohort, and during your applied for on-campus.", { endorsed: true })], { subcategory: "Quiz 8" }),
  q(9148, 0, 6.5, "anon", "Assignments", "A2 extension because of the outage?", "Are we getting extra time since Moodle was down?", [a("admin", 8, "Yes, see the announcement: due Saturday 23:55 now.", { endorsed: true })], { subcategory: "A2" }),
  q(9149, 0, 4.2, "Hana Sato", "Lectures", "Residual graph: why do back edges exist?", "Ford-Fulkerson adds reverse edges. What do they mean physically?", [a("tutor", 6, "They let a later path 'undo' flow an earlier path sent the wrong way. Without them the greedy choice can get stuck below the max flow.", { endorsed: true, votes: 3 })]),
  q(9150, 0, 2.8, "Chloe Nguyen", "Exams", "Is the final exam open book?", "Couldn't find it in the unit guide.", [a("admin", 5, "Closed book. One A4 sheet of handwritten notes, both sides.", { endorsed: true, votes: 6 })]),
  q(9151, 0, 1.1, "Zara Ahmed", "Assignments", "A2: my solution passes locally but times out on Moodle", "Same input, 0.8 s locally, timeout on the autograder.", [a("Lucas Martin", 3, "Are you using input() in a loop? sys.stdin is much faster."), c("Zara Ahmed", 5, "That was it. 0.2 s now.")], { subcategory: "A2" }),
  q(9152, 0, 0.6, "anon", "Exams", "Exam clash with MAT1830?", "Both exams show 4 January on my provisional timetable.", []),
  q(9153, 0, 0.15, "Ella Murphy", "Assignments", "A2 Q3: negative edges but no negative cycles, can I still early-stop?", "If a round changes nothing, can I stop before |V| - 1 rounds?", [], { subcategory: "A2" }),

  // ---------------------------------------------------------------- FIT2086
  q(9231, 1, 71, "anon", "General", "Attendance codes for studios", "Where do we enter the attendance code?", [a("tutor2", 2, "On the Moodle page for your studio week, under 'Attendance'. The code is shown at the start of the studio.", { endorsed: true })]),
  q(9232, 1, 65, "Arjun Mehta", "Lectures", "The range of Z+", "Does Z+ include 0 in this unit?", [a("admin", 4, "No. Z+ starts at 1 here; we write Z≥0 when we want 0.", { endorsed: true, votes: 4 })]),
  p(9233, 1, 62, "Ivy Chen", "Social", "R cheat sheet I made", "One page of the R functions we used in weeks 1–3. Hope it helps (attached as PDF on the original post).", [c("Ravi Iyer", 6, "Lifesaver, thanks!"), c("tutor", 9, "Nice. Remember you can't bring it into the eExam, but it's great for the assignments.")], { votes: 18 }),
  q(9234, 1, 59, "anon", "Assignments", "A1: is a hand-drawn graph OK for Q3.1?", "Drawing it in R takes forever.", [a("tutor", 5, "A neat hand-drawn sketch with labelled axes is fine for Q3.1.", { endorsed: true })], { subcategory: "A1" }),
  q(9235, 1, 56, "Daniel Park", "Assignments", "A1 Q2: Taylor series, how many terms?", "The question doesn't say.", [a("tutor2", 6, "Second order is enough.", { endorsed: true })], { subcategory: "A1" }),
  q(9236, 1, 54, "anon", "Assignments", "A1: forgot to attach my R code", "I submitted the PDF only. The deadline passed an hour ago.", [a("admin", 2, "Email the code to the unit admin address within 24 hours, unchanged since the deadline. We'll attach it.", { endorsed: true })], { subcategory: "A1" }),
  q(9237, 1, 48, "Lucas Martin", "Lectures", "Why divide by n - 1 for the sample variance?", "Intuitively, why not n?", [a("admin", 7, "Because the deviations are taken from the sample mean, which is fitted to the same data. That uses up one degree of freedom, so dividing by n underestimates on average.", { endorsed: true, votes: 6 })]),
  q(9238, 1, 44, "anon", "Studios", "Studio 5 Q4: p-value is 0.051, reject or not?", "At α = 0.05.", [a("tutor", 4, "Don't reject at 5%. Report the p-value and say the evidence is weak, not absent.", { endorsed: true })]),
  p(9239, 1, 42, "Hana Sato", "Social", "Reject H0 (a poem)", "Roses are red, our p-values are small, reject the null and ignore it all.", [c("tutor2", 2, "Please don't ignore it all 😄")], { votes: 15 }),
  q(9240, 1, 34, "Kenji Mori", "Assignments", "A2: A2 release time?", "Moodle says A2 opens today but I can't see it.", [a("admin", 1, "It opens at 5pm. Refresh after that.", { endorsed: true })], { subcategory: "A2" }),
  q(9241, 1, 28, "anon", "Assignments", "A2 submitted the wrong file", "I uploaded my A1 PDF to the A2 box. It's past the deadline.", [a("tutor", 3, "Email the unit admin with the right file. Don't resubmit on Moodle; it would count as late.", { endorsed: true })], { subcategory: "A2" }),
  q(9242, 1, 24, "Zara Ahmed", "Lectures", "Week 7: why is the LASSO not differentiable at 0?", "And why does that cause exact zeros?", [a("admin", 9, "The absolute value has a corner at 0. At the corner, the penalty's subgradient covers a whole interval, so the optimum can sit exactly at 0 for a range of data.", { endorsed: true, votes: 5 })]),
  q(9243, 1, 19, "anon", "Assignments", "A3: seed value?", "Which seed do you want?", [a("tutor2", 2, "set.seed(2086) at the top of the script.", { endorsed: true })], { subcategory: "A3" }),
  q(9244, 1, 17, "Mei Wong", "Assignments", "A3 report length", "Is there a page limit?", [a("admin", 4, "No hard limit, but most good reports are 8–12 pages.", { endorsed: true })], { subcategory: "A3" }),
  q(9245, 1, 13, "anon", "Exams", "Do we need to know KIC?", "AIC and BIC are in the notes, KIC only in one slide.", [a("admin", 20, "Knowing it would not hurt, but the exam focuses on AIC and BIC.", { endorsed: true })]),
  q(9246, 1, 8, "Ella Murphy", "Exams", "Calculating e^2.132 by hand?", "Will we need to compute exponentials without a calculator?", [a("tutor", 6, "No, you'll have an approved calculator.", { endorsed: true })]),
  q(9247, 1, 5.5, "anon", "Exams", "Normal tables provided?", "Or do we compute probabilities with the calculator?", [a("admin", 10, "Tables are in the eExam as a resource.", { endorsed: true })]),
  q(9248, 1, 3.6, "Noah Kim", "Exams", "Mathematical symbols in the eExam", "How do we type σ² or β-hat?", [a("tutor2", 8, "Write 'sigma^2' and 'beta_hat'. Markers read anything clear.", { endorsed: true, votes: 4 })]),
  q(9249, 1, 2.2, "anon", "Exams", "Consultations during SWOT vac?", "Will there be any?", [a("admin", 18, "Yes: Monday and Thursday 10–12 in the first week of SWOT vac. Details next week.", { endorsed: true })]),
  q(9250, 1, 1.3, "Jack Turner", "Exams", "Covariance of a sum: exam formula?", "Is Var(X + Y) = Var X + Var Y + 2Cov(X, Y) on the formula sheet?", [a("Aisha Bello", 2, "It was on last year's sheet, page 1.")]),
  q(9251, 1, 0.45, "Sofia Petrova", "Studios", "Studio 11 Q5 bootstrap answer differs", "My interval is (2.31, 3.02) and the solution says (2.28, 3.05).", []),

  // ---------------------------------------------------------------- FIT3171
  q(9331, 2, 72, "anon", "Software help", "Docker or the VM?", "Can I run Oracle in Docker instead of the VM?", [a("tutor2", 3, "The VM is supported. Docker works on Intel machines, but we can't help with it.", { endorsed: true })]),
  p(9332, 2, 70, "Arjun Mehta", "Social", "Job openings: database internships", "A few companies are posting summer data internships on the careers site. Worth a look if you enjoy this unit.", [c("Ethan Brooks", 9, "Thanks for the heads up.")], { votes: 5 }),
  q(9333, 2, 64, "Lucas Martin", "Labs", "Lab 2: is my ERD right?", "Should STUDENT and UNIT be linked through ENROLMENT?", [a("tutor", 4, "Yes, ENROLMENT is the associative entity. Make it private next time if it includes your full answer.", { endorsed: true })], { subcategory: "Lab 2" }),
  q(9334, 2, 58, "anon", "Labs", "Lab 3 due Monday for everyone?", "My lab is on Friday, so I only get the weekend.", [a("admin", 2, "Each lab is released the Saturday before, so everyone has the same week. Start before your lab, finish after it.", { endorsed: true })], { subcategory: "Lab 3" }),
  q(9335, 2, 53, "Kenji Mori", "Assignments", "A1: associative entity with its own attributes", "A TRAINING_RECORD has a completion date. Is that still an associative entity?", [a("tutor2", 6, "Yes. An associative entity can have its own attributes.", { endorsed: true, votes: 2 })], { subcategory: "A1" }),
  q(9336, 2, 51, "Zara Ahmed", "Assignments", "A1: protect the candidate key", "If I use a surrogate key, how do I keep the natural key unique?", [a("tutor", 5, "Add a UNIQUE constraint on the candidate key columns.", { endorsed: true })], { subcategory: "A1" }),
  q(9337, 2, 49, "anon", "Assignments", "A1: logical model PDF export loses data types", "The PDF export doesn't show the data types.", [a("tutor2", 7, "Turn on 'Show data types' in the diagram properties before you export.", { endorsed: true })], { subcategory: "A1" }),
  q(9338, 2, 46, "Ethan Brooks", "Assignments", "A1: word processor for the answers?", "Can we write Task 1 in Google Docs and export a PDF?", [a("tutor", 3, "Any editor is fine if you submit a PDF.", { endorsed: true })], { subcategory: "A1" }),
  q(9339, 2, 43, "anon", "Assignments", "A1 AI declaration", "Where do we put the declaration?", [a("admin", 5, "First page of your PDF. Say which tool you used and for what, or that you used none.", { endorsed: true, votes: 3 })], { subcategory: "A1" }),
  q(9340, 2, 38, "Mei Wong", "Class tests", "Class test 1: union compatibility", "What makes two relations union-compatible?", [a("tutor", 4, "Same number of attributes with matching domains, in the same order.", { endorsed: true })], { subcategory: "Class test 1" }),
  q(9341, 2, 32, "anon", "Class tests", "Class test 1: relational algebra format", "Can we write the answer as one expression or step by step?", [a("tutor2", 6, "Either, if each step is named.", { endorsed: true })], { subcategory: "Class test 1" }),
  s(9342, 2, 27, "admin", "Announcements", "A1 grades released", "A1 marks and feedback are on Moodle. If you submitted with an approved extension, marks follow within a week.", [c("anon", 5, "When do extension marks come out exactly?"), c("admin", 8, "By Friday next week.")]),
  q(9343, 2, 21, "Ravi Iyer", "Assignments", "A2: TO_DATE format for times?", "Do we include seconds?", [a("tutor", 3, "Use 'DD-Mon-YYYY HH24:MI'. No seconds.", { endorsed: true })], { subcategory: "A2" }),
  q(9344, 2, 18, "anon", "Assignments", "A2 MongoDB part: insert many or one?", "Task 4 asks to insert documents. insertMany or one by one?", [a("tutor2", 5, "insertMany is fine.", { endorsed: true })], { subcategory: "A2" }),
  q(9345, 2, 15, "Ivy Chen", "Labs", "Lab 8: trigger fires once instead of per row", "My trigger only updates one row.", [a("tutor", 4, "Add FOR EACH ROW. Without it, it is a statement-level trigger.", { endorsed: true, votes: 4 })], { subcategory: "Lab 8" }),
  q(9346, 2, 11, "anon", "Assignments", "A2 grade release for the September submission?", "Those of us with extensions, when do we get marks?", [a("admin", 9, "Within two weeks of your extended due date.", { endorsed: true })], { subcategory: "A2" }),
  q(9347, 2, 7, "Hana Sato", "Assignments", "A3 Q1: precedence graph, include read-read edges?", "Two reads of the same item don't conflict, right?", [a("tutor", 5, "Right, only read-write, write-read and write-write pairs give edges.", { endorsed: true, votes: 3 })], { subcategory: "A3" }),
  q(9348, 2, 5, "Daniel Park", "Assignments", "A3 Q3: savepoint naming rules?", "Any convention for savepoint names?", [a("tutor2", 6, "Any valid identifier. Make them say what they protect, e.g. before_payment.", { endorsed: true })], { subcategory: "A3" }),
  q(9349, 2, 3.3, "anon", "Class tests", "Class test 2 time slot change", "My slot clashes with a FIT2004 applied session.", [a("admin", 6, "Fill in the alternative arrangement form by Monday; we'll move you.", { endorsed: true })], { subcategory: "Class test 2" }),
  q(9350, 2, 1.7, "Grace O'Neill", "Lectures", "Week 11: is two-phase locking enough to avoid deadlock?", "Or does it only guarantee serialisability?", [a("tutor", 9, "Only serialisability. Basic 2PL can still deadlock; that's why Oracle detects and breaks them.", { endorsed: true })]),
  q(9351, 2, 0.9, "anon", "Assignments", "A3: is the redo/undo question based on the week 11 log?", "Or a new log in the spec?", []),
  q(9352, 2, 0.1, "Noah Kim", "Software help", "GlobalProtect won't connect on hotel Wi-Fi", "Keeps timing out. Any workaround?"),

  // ---------------------------------------------------------------- MAT1830
  q(9431, 3, 70, "anon", "General", "Is there a textbook?", "Or just the lecture notes?", [a("admin", 3, "The lecture notes are the textbook. They are on Moodle as one PDF.", { endorsed: true })]),
  q(9432, 3, 66, "Mei Wong", "Lectures", "Implication truth table: why is F → F true?", "It feels wrong.", [a("tutor", 4, "'If it rains, I take an umbrella' is not broken on a dry day, whatever I do. An implication is only false when the condition holds and the result doesn't.", { endorsed: true, votes: 7 })]),
  p(9433, 3, 64, "Leo Rossi", "Social", "MAT1830 study group Wednesdays", "Matheson library, Wednesdays 4pm. All welcome.", [c("Ivy Chen", 2, "Count me in."), c("Aisha Bello", 5, "Is it still on this week?"), c("Leo Rossi", 6, "Yes!")], { votes: 6 }),
  q(9434, 3, 58, "anon", "Problem sets", "Problem set 2: can we use set-builder notation?", "Or do we need to list elements?", [a("tutor2", 2, "Set-builder notation is fine.", { endorsed: true })], { subcategory: "Problem set 2" }),
  q(9435, 3, 52, "Arjun Mehta", "Lectures", "Functions: injective vs surjective examples", "Any intuitive way to remember which is which?", [a("tutor", 5, "Injective: no two inputs share an output. Surjective: every output is hit. Bijective: both.", { endorsed: true, votes: 4 })]),
  q(9436, 3, 47, "anon", "Problem sets", "Problem set 3 Q5: proof by induction format", "Do we have to write 'base case' and 'inductive step' as headings?", [a("tutor2", 3, "Not required, but it helps markers. Always say clearly where you use the hypothesis.", { endorsed: true })], { subcategory: "Problem set 3" }),
  q(9437, 3, 42, "Daniel Park", "Exams", "Mid-sem: can we bring a calculator?", "In case of arithmetic.", [a("admin", 2, "No calculators. The arithmetic is small.", { endorsed: true })], { subcategory: "Mid-semester test" }),
  q(9438, 3, 38, "anon", "Lectures", "Is 0 a natural number?", "The notes and my high school disagree.", [a("admin", 4, "In this unit, ℕ = {0, 1, 2, ...}. Conventions vary; we say which one we mean.", { endorsed: true, votes: 5 })]),
  s(9439, 3, 34, "tutor", "Exams", "Mid-semester test solutions", "Solutions are on Moodle. Marks next week.", [c("anon", 5, "Q4 solution has a typo in the last line?"), c("tutor", 8, "Fixed, thanks.")], { subcategory: "Mid-semester test" }),
  q(9440, 3, 28, "Chloe Nguyen", "Problem sets", "Problem set 5 Q2: relation properties", "Is the empty relation transitive?", [a("tutor", 3, "Yes, vacuously: there are no pairs to check.", { endorsed: true, votes: 3 })], { subcategory: "Problem set 5" }),
  q(9441, 3, 21, "anon", "Lectures", "Equivalence classes: notation [a] vs a/~", "Are they the same?", [a("tutor2", 5, "Same thing. We use [a].", { endorsed: true })]),
  q(9442, 3, 16, "Ethan Brooks", "Problem sets", "Problem set 6 Q4: counting with repetition", "Is order important here?", [a("tutor", 7, "No, it's a multiset. Use stars and bars.", { endorsed: true })], { subcategory: "Problem set 6" }),
  q(9443, 3, 12, "anon", "Lectures", "Binomial theorem: proof by counting", "How does choosing from (x + y)^n give C(n, k)?", [a("tutor2", 6, "Each term picks x from k of the n brackets and y from the rest. There are C(n, k) ways to choose which k.", { endorsed: true, votes: 2 })]),
  q(9444, 3, 8, "Ravi Iyer", "Problem sets", "Problem set 8 Q1: do we simplify the recurrence?", "Or is the closed form enough?", [a("tutor", 4, "Give the closed form and check it against the first three terms.", { endorsed: true })], { subcategory: "Problem set 8" }),
  q(9445, 3, 4.5, "anon", "Exams", "Exam: how many marks for each question?", "Same for all six?", [a("admin", 9, "Not equal. Marks are shown on each question; the total is 100.", { endorsed: true })]),
  q(9446, 3, 2.6, "Kenji Mori", "Lectures", "Trees: why does a tree with n vertices have n - 1 edges?", "Is there an intuitive proof?", [a("Sofia Petrova", 3, "Remove a leaf and its edge: you get a tree with one less of each. Induct down to a single vertex."), c("tutor", 8, "Exactly the proof in the notes, nicely put.")]),
  q(9447, 3, 0.8, "anon", "Exams", "2025 paper Q6: graph colouring answer", "Isn't the chromatic number 3, not 4?", []),
];
