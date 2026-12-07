import {
  acceptInvitation,
  createClient,
  createConfig,
  createGrant,
  createProject,
  inviteMember,
  listProjects,
  switchExperimentalFeature,
} from "@flagnetic/api";

import { adminClient } from "./support/console";
import { startDex, stopDex } from "./support/dex";
import { startKeycloak, stopKeycloak } from "./support/keycloak";
import { startMailpit, stopMailpit } from "./support/mailpit";
import {
  addressOf,
  bootstrap,
  build,
  freePort,
  remember,
  secondProject,
  seededProject,
  serve,
  viewer,
} from "./support/instance";

/**
 * Builds the console and the binary that embeds it, starts Dex, Keycloak
 * and Mailpit in Docker, starts the binary against PostgreSQL with the test clock,
 * bootstraps an instance admin through the CLI, and seeds through the
 * management API with the generated client: the experimental features the
 * specs use, two projects and a viewer of the first.
 */
export default async function globalSetup(): Promise<void> {
  const binary = await build();
  const token = await bootstrap(binary);
  // Dex and Keycloak send the browser back to the instance, so they are
  // configured with the address the instance is about to listen on.
  // Keycloak takes the longest to start: the three start at once.
  const port = await freePort();
  const instance = addressOf(port);
  try {
    // Nothing mails until a spec configures the SMTP server; Mailpit only
    // waits for it.
    const started = await Promise.allSettled([
      startDex(instance),
      startKeycloak(instance),
      startMailpit(),
    ]);
    const failed = started.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    const { baseURL } = await serve(binary, port);
    const client = adminClient(baseURL, token);

    // The specs share the instance, so the experimental features they use
    // are on from the start.
    for (const feature of ["passkeys", "oauth2"] as const) {
      const switched = await switchExperimentalFeature({
        client,
        path: { feature },
        body: { enabled: true },
      });
      if (switched.error) {
        throw new Error(`switching ${feature} on failed: ${JSON.stringify(switched.error)}`);
      }
    }

    for (const project of [seededProject, secondProject]) {
      const created = await createProject({ client, body: project });
      if (created.error) {
        throw new Error(`seeding ${project.key} failed: ${JSON.stringify(created.error)}`);
      }
    }
    const projects = await listProjects({ client });
    for (const project of [seededProject, secondProject]) {
      if (!projects.data?.items.some((seeded) => seeded.key === project.key)) {
        throw new Error(`the seeded project ${project.key} is not in the project list`);
      }
    }

    // The viewer: invited by the instance admin, the invitation accepted
    // with its secret (the last segment of the one-time link), then granted
    // viewer in the first project only.
    const invited = await inviteMember({
      client,
      body: { email: viewer.email, display_name: viewer.name },
    });
    const link = invited.data?.invitation?.url;
    if (!invited.data || !link) {
      throw new Error(`inviting ${viewer.email} failed: ${JSON.stringify(invited.error)}`);
    }
    const anonymous = createClient(createConfig({ baseUrl: `${baseURL}/api/v1` }));
    const accepted = await acceptInvitation({
      client: anonymous,
      path: { secret: link.slice(link.lastIndexOf("/") + 1) },
      body: { password: viewer.password },
    });
    if (accepted.error) {
      throw new Error(`accepting the invitation failed: ${JSON.stringify(accepted.error)}`);
    }
    const granted = await createGrant({
      client,
      path: { project: seededProject.key },
      body: { member: invited.data.member.id, role: "viewer" },
    });
    if (granted.error) {
      throw new Error(`granting viewer failed: ${JSON.stringify(granted.error)}`);
    }

    remember({ baseURL, token });
  } catch (error) {
    // A failed setup is not followed by the teardown.
    await stopMailpit();
    await stopKeycloak();
    await stopDex();
    throw error;
  }
}
