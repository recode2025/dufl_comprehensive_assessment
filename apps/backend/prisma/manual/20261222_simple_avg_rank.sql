-- 为 StudentAcademicSummary 新增不加权均分（算术均分 simpleAvg）及其年级/班级/专业排名。
-- 本文件仅供数据库管理员审阅并在备份后于生产 MySQL 执行；不会自动运行。
-- 执行后请在后台点击「重建排名」（或调用 /grades/academic-summary/rebuild）回填历史汇总数据。

ALTER TABLE `StudentAcademicSummary`
  ADD COLUMN `simpleAvg` DECIMAL(6,2) NULL AFTER `weightedAvg`,
  ADD COLUMN `simpleAvgRankGrade` INTEGER NULL AFTER `avgRankMajor`,
  ADD COLUMN `simpleAvgRankClass` INTEGER NULL AFTER `simpleAvgRankGrade`,
  ADD COLUMN `simpleAvgRankMajor` INTEGER NULL AFTER `simpleAvgRankClass`,
  ADD INDEX `StudentAcademicSummary_termKey_cohortGrade_simpleAvg_idx`(`termKey`, `cohortGrade`, `simpleAvg`);
