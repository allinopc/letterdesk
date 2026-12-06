ALTER TABLE "Template" ADD COLUMN "subjectVariants" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "Template" ADD COLUMN "candidateVariables" TEXT NOT NULL DEFAULT '[]';
CREATE TABLE "TemplateVariableSet" (
  "userId" TEXT NOT NULL,
  "data" TEXT NOT NULL DEFAULT '[]',
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TemplateVariableSet_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "TemplateVariableSet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
