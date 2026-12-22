import { Command } from 'commander';
import { execSync, execFileSync } from 'child_process';
import chalk from 'chalk';
import { HttpClient } from '../http.js';
import { printJson, progressOutput } from '../output.js';
import { confirm } from '../prompt.js';

interface UpgradeOptions {
  dryRun?: boolean;
  rollback?: boolean;
  yes?: boolean;
  json?: boolean;
}

interface VersionResponse {
  version: string;
  schemaVersion: string | null;
  pendingMigrations: string[];
  databaseUpToDate: boolean;
}

interface PreUpgradeCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}

interface PreUpgradeValidationResult {
  canProceed: boolean;
  checks: PreUpgradeCheck[];
  summary: {
    passed: number;
    warnings: number;
    failures: number;
  };
}

interface ConfigCompatibilityIssue {
  type: 'error' | 'warning';
  path: string;
  message: string;
  currentValue?: string;
  requiredValue?: string;
}

interface ConfigCompatibilityResult {
  compatible: boolean;
  version: string;
  issues: ConfigCompatibilityIssue[];
  summary: {
    errors: number;
    warnings: number;
  };
}

interface HealthCheckResult {
  healthy: boolean;
  version: string | null;
  checks: PreUpgradeCheck[];
  summary: PreUpgradeValidationResult['summary'];
}

export async function getUpgradeHealth(client: Pick<HttpClient, 'get'>): Promise<HealthCheckResult> {
  return client.get<HealthCheckResult>('/admin/upgrade/health');
}

/**
 * Applies the migrations, then runs the post-upgrade checks.
 *
 * `recover` handles a failed deployment. A failure after migrations have
 * been applied goes to `verifyFailed`.
 */
export async function deployThenVerify(steps: {
  deploy: () => void;
  verify: () => Promise<void>;
  recover: (deployError: unknown) => Promise<void>;
  verifyFailed: (verifyError: unknown) => void;
}): Promise<'applied' | 'deploy-failed'> {
  try {
    steps.deploy();
  } catch (deployError) {
    await steps.recover(deployError);
    return 'deploy-failed';
  }
  try {
    await steps.verify();
  } catch (verifyError) {
    steps.verifyFailed(verifyError);
  }
  return 'applied';
}

/**
 * Registers `idenplane upgrade`, which runs pre-flight checks (server
 * connectivity, pending migrations, pre-upgrade validation,
 * config compatibility) and then applies pending database migrations via
 * `prisma migrate deploy`, followed by a post-upgrade health check. Supports
 * `--dry-run` (preview only), `--yes` (skip confirmations), `--json`, and
 * `--rollback` (roll back the last applied migration via
 * `prisma migrate resolve --rolled-back`).
 */
export function registerUpgradeCommand(program: Command): void {
  program
    .command('upgrade')
    .description('Upgrade Idenplane: run pre-flight checks then apply database migrations')
    .option('--dry-run', 'Preview what would change without applying')
    .option('--rollback', 'Roll back the last applied database migration')
    .option('--yes', 'Skip confirmation prompts')
    .option('--json', 'Output results as JSON')
    .action(async (opts: UpgradeOptions) => {
      const report = await runUpgrade(opts);
      if (opts.json) printJson(report);
    });
}

async function runUpgrade(opts: UpgradeOptions): Promise<Record<string, unknown>> {
  const isDryRun = Boolean(opts.dryRun);
  const { log, stream, success, warn } = progressOutput(opts);

  log(chalk.bold('\n  Idenplane Upgrade\n'));

  // ------------------------------------------------------------------ //
  // Step 1: Pre-flight – server connectivity                             //
  // ------------------------------------------------------------------ //
  stream.write(chalk.dim('  Checking server connectivity... '));
  let versionInfo: VersionResponse;
  try {
    const client = new HttpClient();
    versionInfo = await client.get<VersionResponse>('/admin/system/version');
    log(chalk.green('OK'));
  } catch {
    log(chalk.red('FAILED'));
    console.error(chalk.red('\n  Cannot connect to the Idenplane server.'));
    console.error(chalk.dim('  Make sure the server is running and `idenplane config set-url` is correct.\n'));
    process.exitCode = 1;
    return { error: 'Cannot connect to the Idenplane server.' };
  }

  // ------------------------------------------------------------------ //
  // Step 2: Pre-flight – display current version                        //
  // ------------------------------------------------------------------ //
  log(`  Server version      : ${chalk.bold(versionInfo.version)}`);
  log(
    `  Database schema     : ${
      versionInfo.schemaVersion
        ? chalk.bold(versionInfo.schemaVersion)
        : chalk.dim('(none)')
    }`,
  );

  // ------------------------------------------------------------------ //
  // Step 3: Pre-flight – migration status                               //
  // ------------------------------------------------------------------ //
  if (opts.rollback) return handleRollback(opts);

  const { pendingMigrations } = versionInfo;
  if (versionInfo.databaseUpToDate || pendingMigrations.length === 0) {
    success('\n  Database is already up to date. Nothing to migrate.');
    return { dryRun: isDryRun, pendingMigrations: [] };
  }

  if (!isDryRun) {
    warn('  Create a database backup before running local migrations.');
  }

  log(`\n  Pending migrations (${chalk.yellow(String(pendingMigrations.length))}):`);
  for (const m of pendingMigrations) {
    log(`    ${chalk.cyan('→')} ${m}`);
  }

  if (isDryRun) {
    log(chalk.dim('\n  Dry run complete — no changes applied.'));
    return { dryRun: true, pendingMigrations };
  }

  // Combine all phases into one report, including results before an early exit.
  const report: Record<string, unknown> = {};

  // ------------------------------------------------------------------ //
  // Step 4: Pre-upgrade validation                                      //
  // ------------------------------------------------------------------ //
  stream.write(chalk.dim('\n  Running pre-upgrade validation checks... '));
  let validationResult: PreUpgradeValidationResult;
  try {
    const client = new HttpClient();
    validationResult = await client.get<PreUpgradeValidationResult>('/admin/upgrade/pre-validation');
    log(chalk.green('OK'));
  } catch (validationError) {
    log(chalk.yellow('WARNING'));
    console.error(chalk.yellow('  Pre-upgrade validation could not be reached. Continuing anyway.'));
    report.preValidationError = String(validationError);
    validationResult = {
      canProceed: true,
      checks: [],
      summary: { passed: 0, warnings: 0, failures: 0 },
    };
  }

  report.preValidation = validationResult;

  // Display validation results
  log(chalk.dim('  ─────────────────────────────────────────────'));
  for (const check of validationResult.checks) {
    const statusIcon = check.status === 'pass' ? chalk.green('✓') : check.status === 'warn' ? chalk.yellow('!') : chalk.red('✗');
    const statusLabel = check.status.toUpperCase();
    log(`  ${statusIcon} ${chalk.bold(statusLabel.padEnd(5))} ${check.message}`);
    if (check.details) {
      log(chalk.dim(`    ${check.details}`));
    }
  }
  log(chalk.dim('  ─────────────────────────────────────────────'));

  const { summary } = validationResult;
  log(
    `  ${chalk.green(String(summary.passed))} passed  ` +
    `${chalk.yellow(String(summary.warnings))} warnings  ` +
    `${chalk.red(String(summary.failures))} failures`,
  );

  if (!validationResult.canProceed) {
    console.error(chalk.red('\n  Pre-upgrade validation failed. Cannot proceed with upgrade.'));
    console.error(chalk.dim('  Fix the issues above and retry.\n'));
    process.exitCode = 1;
    return report;
  }

  if (summary.failures > 0) {
    console.error(chalk.red('\n  Pre-upgrade validation has failures. Cannot proceed with upgrade.'));
    console.error(chalk.dim('  Fix the issues above and retry.\n'));
    process.exitCode = 1;
    return report;
  }

  if (summary.warnings > 0) {
    log(chalk.yellow(`\n  ${summary.warnings} warning(s) — review above before continuing.`));
  }

  // ------------------------------------------------------------------ //
  // Step 5: Configuration compatibility check                            //
  // ------------------------------------------------------------------ //
  stream.write(chalk.dim('\n  Checking configuration compatibility... '));
  let configCompatibility: ConfigCompatibilityResult;
  try {
    const client = new HttpClient();
    configCompatibility = await client.get<ConfigCompatibilityResult>('/admin/upgrade/config-compatibility');
    log(chalk.green('OK'));
  } catch (configError) {
    log(chalk.yellow('WARNING'));
    console.error(chalk.yellow('  Configuration compatibility check could not be reached. Continuing anyway.'));
    report.configCompatibilityError = String(configError);
    configCompatibility = {
      compatible: true,
      version: versionInfo.version,
      issues: [],
      summary: { errors: 0, warnings: 0 },
    };
  }

  report.configCompatibility = configCompatibility;

  // Display config compatibility results
  if (configCompatibility.issues.length > 0) {
    log(chalk.dim('  ─────────────────────────────────────────────'));
    for (const issue of configCompatibility.issues) {
      const statusIcon = issue.type === 'error' ? chalk.red('✗') : chalk.yellow('!');
      const statusLabel = issue.type.toUpperCase();
      log(`  ${statusIcon} ${chalk.bold(statusLabel.padEnd(6))} ${issue.message}`);
      log(chalk.dim(`    Path: ${issue.path}`));
      if (issue.currentValue) {
        log(chalk.dim(`    Current: ${issue.currentValue}`));
      }
      if (issue.requiredValue) {
        log(chalk.dim(`    Required: ${issue.requiredValue}`));
      }
    }
    log(chalk.dim('  ─────────────────────────────────────────────'));
  }

  const { summary: configSummary } = configCompatibility;
  log(
    `  ${configSummary.errors === 0 ? chalk.green(String(configSummary.errors)) : chalk.red(String(configSummary.errors))} errors  ` +
    `${configSummary.warnings === 0 ? chalk.green(String(configSummary.warnings)) : chalk.yellow(String(configSummary.warnings))} warnings`,
  );

  if (!configCompatibility.compatible) {
    console.error(chalk.red('\n  Configuration is not compatible with the target version. Cannot proceed with upgrade.'));
    console.error(chalk.dim('  Fix the issues above and retry.\n'));
    process.exitCode = 1;
    return report;
  }

  if (configSummary.warnings > 0) {
    log(chalk.yellow(`\n  ${configSummary.warnings} configuration warning(s) — review above before continuing.`));
  }

  // ------------------------------------------------------------------ //
  // Step 6: Confirm + apply                                             //
  // ------------------------------------------------------------------ //
  if (!opts.yes) {
    const ok = await confirm(
      `\n  Apply ${pendingMigrations.length} migration(s) now?`,
      stream,
    );
    if (!ok) {
      log(chalk.dim('  Aborted.'));
      return { ...report, aborted: true };
    }
  }

  log(chalk.dim('\n  Running: prisma migrate deploy\n'));

  // Progress indicator for migration execution
  const totalMigrations = pendingMigrations.length;
  log(chalk.dim(`  Applying ${totalMigrations} migration(s)...`));

  await deployThenVerify({
    deploy: () => {
      execSync('npx prisma migrate deploy', {
        encoding: 'utf-8',
        stdio: ['inherit', 'ignore', 'pipe'],
      });
      report.applied = pendingMigrations;
      report.migrationSuccess = true;
      log(`  ${chalk.green('✓')} All ${totalMigrations} migration(s) applied successfully.`);
    },
    verify: async () => {
      // ------------------------------------------------------------------ //
      // Step 7: Post-upgrade health verification                             //
      // ------------------------------------------------------------------ //
      stream.write(chalk.dim('\n  Verifying system health after upgrade... '));
      let healthResult: HealthCheckResult;
      try {
        const client = new HttpClient();
        healthResult = await getUpgradeHealth(client);
        log(chalk.green('OK'));
      } catch (healthError) {
        log(chalk.yellow('WARNING'));
        console.error(chalk.yellow('    Could not verify system health after upgrade. Please check the server manually.'));
        report.healthCheckError = String(healthError);
        return;
      }

      log(chalk.dim('  ─────────────────────────────────────────────'));
      for (const check of healthResult.checks) {
        const icon = check.status === 'pass' ? chalk.green('✓') : check.status === 'warn' ? chalk.yellow('!') : chalk.red('✗');
        log(`  ${icon} ${check.name}: ${check.message}`);
        if (check.details) log(chalk.dim(`    ${check.details}`));
      }
      log(chalk.dim('  ─────────────────────────────────────────────'));

      if (!healthResult.healthy) {
        warn('\n  ⚠ System health check reported issues. The upgrade completed, but please verify the system is functioning correctly.');
        report.healthIssues = healthResult;
      } else {
        report.healthOk = true;
        report.health = healthResult;
      }
    },
    recover: async (err: unknown) => {
      const msg =
        err instanceof Error && 'stderr' in err
          ? String((err as NodeJS.ErrnoException & { stderr?: Buffer }).stderr)
          : String(err);
      console.error(chalk.red('\n  Migration failed:\n'));
      console.error(chalk.red(msg));

      warn('  Review the migration error and restore your database backup if needed.');
      Object.assign(report, { upgradeFailed: true, rolledBack: false, backupPath: null });
      process.exitCode = 1;
    },
    verifyFailed: (err: unknown) => {
      console.error(chalk.red(`\n  The migrations were applied, but the post-upgrade check failed: ${err instanceof Error ? err.message : String(err)}`));
      console.error(chalk.dim('  No rollback was attempted. Verify the server manually.\n'));
      report.postUpgradeCheckError = String(err);
      process.exitCode = 1;
    },
  });
  return report;
}

async function handleRollback(opts: UpgradeOptions): Promise<Record<string, unknown>> {
  const { log, stream, success, warn } = progressOutput(opts);
  warn('  Rolling back the last migration using `prisma migrate resolve --rolled-back <name>`.');
  log(chalk.dim('  Determining last applied migration...\n'));

  let statusOutput: string;
  try {
    statusOutput = execSync('npx prisma migrate status 2>&1', {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err: unknown) {
    statusOutput =
      err instanceof Error && 'stdout' in err
        ? String((err as NodeJS.ErrnoException & { stdout?: Buffer }).stdout)
        : '';
  }

  // Find the last line that shows an applied migration (✓ or ✔)
  const applied = (statusOutput.match(/[✓✔]\s+(\S+)/g) ?? [])
    .map((m) => m.replace(/^[✓✔]\s+/, ''));

  if (applied.length === 0) {
    console.error(chalk.red('  No applied migrations found to roll back.'));
    process.exitCode = 1;
    return { error: 'No applied migrations found to roll back.' };
  }

  const lastMigration = applied[applied.length - 1];
  log(`  Last applied migration : ${chalk.bold(lastMigration)}`);

  if (opts.dryRun) {
    log(chalk.dim(`\n  Dry run — would roll back: ${lastMigration}`));
    return { dryRun: true, wouldRollback: lastMigration };
  }

  if (!opts.yes) {
    const ok = await confirm(`\n  Roll back migration "${lastMigration}"?`, stream);
    if (!ok) {
      log(chalk.dim('  Aborted.'));
      return { aborted: true };
    }
  }

  log(chalk.dim(`\n  Running: prisma migrate resolve --rolled-back ${lastMigration}\n`));
  try {
    const out = execFileSync(
      'npx',
      ['prisma', 'migrate', 'resolve', '--rolled-back', lastMigration],
      { encoding: 'utf-8', stdio: ['inherit', 'pipe', 'pipe'] },
    );
    log(out);
    success(`  Rolled back migration "${lastMigration}".`);

    return { rolledBack: lastMigration };
  } catch (err: unknown) {
    const msg =
      err instanceof Error && 'stderr' in err
        ? String((err as NodeJS.ErrnoException & { stderr?: Buffer }).stderr)
        : String(err);
    console.error(chalk.red('\n  Rollback failed:\n'));
    console.error(chalk.red(msg));
    process.exitCode = 1;
    return { error: msg, rolledBack: false };
  }
}
