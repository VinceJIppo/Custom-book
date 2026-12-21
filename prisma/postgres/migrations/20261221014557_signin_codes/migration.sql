-- Sign-in codes: each sign-in email also carries a 6-digit code (lib/auth/magicLink.ts). The row keeps only a keyed hash of it and how many times it was tried.
-- An account also counts the codes tried since it last signed in, so too many turn its codes off until a link is used.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "signinCodeTries" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "LoginToken" ADD COLUMN     "codeHash" TEXT,
ADD COLUMN     "codeTries" INTEGER NOT NULL DEFAULT 0;
