import { emailVerificationRouter } from "./routers/emailVerification";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { projectsRouter } from "./routers/projects";
import { estimatesRouter } from "./routers/estimates";
import { materialsRouter } from "./routers/materials";
import { labourRouter } from "./routers/labour";
import { complianceRouter } from "./routers/compliance";
import { aiRouter } from "./routers/ai";
import { profileRouter } from "./routers/profile";
import { billingRouter } from "./routers/billing";
import { tradeProfilesRouter } from "./routers/tradeProfiles";
import { demoRouter } from "./routers/demo";
import { emailFollowupRouter } from "./routers/emailFollowup";
import { suppliersRouter } from "./routers/suppliers";
import { helpAssistantRouter } from "./routers/helpAssistant";
import { quoteTokensRouter } from "./routers/quoteTokens";
import { depositsRouter } from "./routers/deposits";
import { teamRouter } from "./routers/team";
import { variationsRouter } from "./routers/variations";
import { betaRouter } from "./routers/beta";
import { betaNurtureRouter } from "./routers/betaNurture";
import { fbLeadsRouter } from "./routers/fbLeads";
import { companyMemoryRouter } from "./routers/companyMemory";
import { correctionsRouter } from "./routers/corrections";
import { xeroRouter } from "./routers/xero";
import { voiceRouter } from "./routers/voice";
import { estimateAgentRouter } from "./routers/estimateAgent";
import { getgasSeedRouter } from "./routers/getgasSeed";
import { ebookRouter } from "./routers/ebook";
import { waitlistRouter } from "./routers/waitlist";
import { saasRouter } from "./routers/saas";
import { swmsRouter } from "./routers/swms";

export const appRouter = router({
  system: systemRouter,
  emailVerification: emailVerificationRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),
  projects: projectsRouter,
  estimates: estimatesRouter,
  materials: materialsRouter,
  labour: labourRouter,
  compliance: complianceRouter,
  ai: aiRouter,
  profile: profileRouter,
  billing: billingRouter,
  tradeProfiles: tradeProfilesRouter,
  demo: demoRouter,
  emailFollowup: emailFollowupRouter,
  suppliers: suppliersRouter,
  helpAssistant: helpAssistantRouter,
  quoteTokens: quoteTokensRouter,
  deposits: depositsRouter,
  team: teamRouter,
  variations: variationsRouter,
  beta: betaRouter,
  betaNurture: betaNurtureRouter,
  fbLeads: fbLeadsRouter,
  companyMemory: companyMemoryRouter,
  corrections: correctionsRouter,
  xero: xeroRouter,
  voice: voiceRouter,
  estimateAgent: estimateAgentRouter,
  getgasSeed: getgasSeedRouter,
  ebook: ebookRouter,
  waitlist: waitlistRouter,
  saas: saasRouter,
  swms: swmsRouter,
});

export type AppRouter = typeof appRouter;
