-- 为 User 新增叠加复审审核权标记（canSecondReview），允许与 CLASS_LEADER / STUDENT 身份共存；
-- 同时应用层支持独立角色 SECOND_REVIEWER（沿用现有字符串 role 列，无需改表枚举）。
-- 本文件仅供数据库管理员审阅并在备份后于生产 MySQL 执行；不会自动运行。

ALTER TABLE `User`
  ADD COLUMN `canSecondReview` BOOLEAN NOT NULL DEFAULT false AFTER `role`;
