import { index, layout, route, type RouteConfig } from "@react-router/dev/routes";

/**
 * URLs carry the locale: every app route lives under `/:locale/...`, and `/`
 * only redirects to the default locale. Pages and their access levels follow
 * docs/DEVELOPMENT_PLAN.md §3.3.
 */
export default [
  index("routes/locale-redirect.tsx"),

  route(":locale", "routes/locale-layout.tsx", [
    // A pathless layout whose error boundary keeps the app frame (plan §3.5).
    layout("routes/shell-errors.tsx", [
      index("routes/home.tsx"),
      route("syllabus", "routes/syllabus.tsx"),
      route("topics/:topicId", "routes/topic.tsx"),
      route("lessons", "routes/lessons.tsx"),
      route("lessons/:slug", "routes/lesson.tsx"),
      route("lessons/:slug/summary", "routes/lesson-summary.tsx"),
      route("practice/:topicId", "routes/practice-start.tsx"),
      route("practice/s/:sessionId", "routes/practice-session.tsx"),
      route("practice/s/:sessionId/summary", "routes/practice-summary.tsx"),
      route("progress", "routes/progress.tsx"),
      route("history", "routes/history.tsx"),
      route("history/practice/:sessionId", "routes/history-practice.tsx"),
      route("report", "routes/report.tsx"),
      route("calculators", "routes/calculators.tsx"),
      route("calculators/voltage-drop", "routes/voltage-drop.tsx"),
      route("calculators/:calculatorId", "routes/calculator.tsx"),
      route("simulator", "routes/simulator.tsx"),
      route("game/power-defence", "routes/game-power-defence.tsx"),
      route("game/power-defence/:levelId", "routes/game-level.tsx"),
      route("game/power-defence/:levelId/build", "routes/game-build.tsx"),
      route("game/power-defence/runs/:runId", "routes/game-run.tsx"),
      route("game/power-defence/runs/:runId/night", "routes/game-night.tsx"),
      route("login", "routes/login.tsx"),
      route("register", "routes/register.tsx"),
      route("logout", "routes/logout.tsx"),
      route("account", "routes/account.tsx"),
      route("teacher/students", "routes/teacher-students.tsx"),
      route("teacher/students/:userId", "routes/teacher-student.tsx"),
      route("teacher/review", "routes/teacher-review.tsx"),
      route("teacher/review/:kind/:id", "routes/teacher-review-entry.tsx"),
      route("teacher/review/:slug", "routes/teacher-review-lesson.tsx"),
      route("teacher/glossary", "routes/teacher-glossary.tsx"),
      route("teacher/glossary/:key", "routes/teacher-glossary-term.tsx"),
      route("teacher/intros", "routes/teacher-intros.tsx"),
      route("teacher/intros/:topicId", "routes/teacher-intro.tsx"),
      route("glossary", "routes/glossary.tsx"),
      route("teacher/reports", "routes/teacher-reports.tsx"),
      route("teacher/reference-tables", "routes/teacher-reference-tables.tsx"),
      route("teacher/reference-tables/new", "routes/teacher-reference-table-new.tsx"),
      route("teacher/reference-tables/:key", "routes/teacher-reference-table.tsx"),
      route("teacher/insights", "routes/teacher-insights.tsx"),
      route("teacher/content", "routes/teacher-content.tsx"),
      route("teacher/content/lessons/new", "routes/teacher-lesson-new.tsx"),
      route("teacher/content/lessons/:slug", "routes/teacher-lesson-edit.tsx"),
      route("teacher/content/calculators/new", "routes/teacher-calculator-new.tsx"),
      route("teacher/content/calculators/:id", "routes/teacher-calculator-edit.tsx"),
    ]),
  ]),
] satisfies RouteConfig;
