-- 成绩单 GPA/均分物化排名表、CourseGrade 归档替代字段、分数替代申请与成绩编辑留痕表。
-- 本文件仅供数据库管理员审阅并在备份后于生产 MySQL 执行；不会自动运行。
-- 若表已存在或字段已添加，请勿重复执行；请先核对 Student.id / CourseGrade.id / FileObject.id 的字符集与排序规则一致。
-- 预期主键类型均为 VARCHAR(191)。若查询到不同排序规则，请先替换下方占位符：
-- SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, CHARACTER_SET_NAME, COLLATION_NAME
-- FROM information_schema.COLUMNS
-- WHERE TABLE_SCHEMA = DATABASE()
--   AND ((TABLE_NAME IN ('Student','CourseGrade','FileObject') AND COLUMN_NAME = 'id'));

ALTER TABLE `CourseGrade`
  ADD COLUMN `status` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN `originalScoreText` VARCHAR(32) NULL,
  ADD COLUMN `originalScoreValue` DECIMAL(5,2) NULL,
  ADD COLUMN `originalScoreFlag` VARCHAR(16) NULL,
  ADD COLUMN `replacedByCourseCode` VARCHAR(32) NULL,
  ADD COLUMN `replacedByCourseName` VARCHAR(128) NULL,
  ADD COLUMN `replacedByTermKey` VARCHAR(16) NULL,
  ADD COLUMN `replacedNote` VARCHAR(255) NULL,
  ADD COLUMN `replacedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedBy` VARCHAR(64) NULL,
  ADD INDEX `CourseGrade_studentId_status_termKey_idx`(`studentId`, `status`, `termKey`),
  ADD INDEX `CourseGrade_studentId_courseCode_idx`(`studentId`, `courseCode`),
  ADD INDEX `CourseGrade_status_termKey_idx`(`status`, `termKey`);

CREATE TABLE `StudentAcademicSummary` (
  `id` VARCHAR(191) NOT NULL,
  `studentId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `termKey` VARCHAR(16) NOT NULL DEFAULT 'ALL',
  `gpa` DECIMAL(4,2) NULL,
  `weightedAvg` DECIMAL(6,2) NULL,
  `totalCredits` DECIMAL(6,1) NOT NULL DEFAULT 0.0,
  `courseCount` INTEGER NOT NULL DEFAULT 0,
  `gpaRankGrade` INTEGER NULL,
  `gpaRankClass` INTEGER NULL,
  `gpaRankMajor` INTEGER NULL,
  `avgRankGrade` INTEGER NULL,
  `avgRankClass` INTEGER NULL,
  `avgRankMajor` INTEGER NULL,
  `cohortGrade` INTEGER NOT NULL,
  `cohortClassId` VARCHAR(191) NOT NULL,
  `cohortMajor` VARCHAR(128) NOT NULL DEFAULT '',
  `hasRetake` BOOLEAN NOT NULL DEFAULT false,
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `StudentAcademicSummary_studentId_termKey_key`(`studentId`, `termKey`),
  INDEX `StudentAcademicSummary_termKey_cohortGrade_gpa_idx`(`termKey`, `cohortGrade`, `gpa`),
  INDEX `StudentAcademicSummary_termKey_cohortGrade_weightedAvg_idx`(`termKey`, `cohortGrade`, `weightedAvg`),
  INDEX `StudentAcademicSummary_termKey_cohortClassId_idx`(`termKey`, `cohortClassId`),
  INDEX `StudentAcademicSummary_termKey_cohortMajor_idx`(`termKey`, `cohortMajor`),
  PRIMARY KEY (`id`),
  CONSTRAINT `StudentAcademicSummary_studentId_fkey`
    FOREIGN KEY (`studentId`) REFERENCES `Student`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GradeReplacementRequest` (
  `id` VARCHAR(191) NOT NULL,
  `studentId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `targetGradeId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `sourceGradeId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `mode` VARCHAR(32) NOT NULL DEFAULT 'UPDATE_TARGET_DELETE_SOURCE',
  `reason` VARCHAR(1000) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  `proofFileId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `targetSnapshot` JSON NOT NULL,
  `sourceSnapshot` JSON NOT NULL,
  `reviewerId` VARCHAR(191) NULL,
  `reviewerName` VARCHAR(64) NULL,
  `reviewedAt` DATETIME(3) NULL,
  `reviewNote` VARCHAR(500) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX `GradeReplacementRequest_status_createdAt_idx`(`status`, `createdAt`),
  INDEX `GradeReplacementRequest_studentId_status_idx`(`studentId`, `status`),
  INDEX `GradeReplacementRequest_targetGradeId_idx`(`targetGradeId`),
  INDEX `GradeReplacementRequest_sourceGradeId_idx`(`sourceGradeId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `GradeReplacementRequest_studentId_fkey`
    FOREIGN KEY (`studentId`) REFERENCES `Student`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `GradeReplacementRequest_targetGradeId_fkey`
    FOREIGN KEY (`targetGradeId`) REFERENCES `CourseGrade`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `GradeReplacementRequest_sourceGradeId_fkey`
    FOREIGN KEY (`sourceGradeId`) REFERENCES `CourseGrade`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `GradeReplacementRequest_proofFileId_fkey`
    FOREIGN KEY (`proofFileId`) REFERENCES `FileObject`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GradeEditLog` (
  `id` VARCHAR(191) NOT NULL,
  `studentId` VARCHAR(191) CHARACTER SET {{ID_CHARSET}} COLLATE {{ID_COLLATION}} NOT NULL,
  `action` VARCHAR(32) NOT NULL,
  `mode` VARCHAR(32) NULL,
  `targetGradeId` VARCHAR(191) NULL,
  `sourceGradeId` VARCHAR(191) NULL,
  `requestId` VARCHAR(191) NULL,
  `targetSnapshot` JSON NULL,
  `sourceSnapshot` JSON NULL,
  `operatorId` VARCHAR(191) NULL,
  `operatorName` VARCHAR(64) NOT NULL DEFAULT '',
  `note` VARCHAR(500) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `GradeEditLog_studentId_createdAt_idx`(`studentId`, `createdAt`),
  INDEX `GradeEditLog_action_createdAt_idx`(`action`, `createdAt`),
  PRIMARY KEY (`id`),
  CONSTRAINT `GradeEditLog_studentId_fkey`
    FOREIGN KEY (`studentId`) REFERENCES `Student`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
