import type { AuthProvider, IdPCertificate, SpCertificate } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { KeyRoundIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDateTime } from "@/i18n/format";
import { authProviderApi } from "@/lib/auth-providers";
import { ApiError } from "@/lib/errors";

/** The certificates an identity provider signs with, by fingerprint and expiry. */
export function IdPCertificates({ certificates }: { certificates: IdPCertificate[] }) {
  const { i18n } = useLingui();
  return (
    <ul className="flex flex-col gap-2">
      {certificates.map((certificate) => {
        const expires = formatDateTime(i18n, certificate.not_after);
        return (
          <li key={certificate.sha256} className="flex flex-col gap-0.5">
            <code className="font-mono text-xs break-all">{certificate.sha256}</code>
            <span className="text-xs text-muted-foreground">
              <Trans>SHA-256 fingerprint, expires {expires}</Trans>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The instance's certificates for the provider, and their rotation in two
 * steps: start puts the next key pair beside the current one, so the SP
 * metadata lists both; once the identity provider has imported that
 * metadata, complete makes the next one current and destroys the old key.
 */
export function SamlCertificates({
  provider,
  onChanged,
  onReload,
}: {
  provider: AuthProvider;
  /** The provider a rotation step answered. */
  onChanged: (saved: AuthProvider) => void;
  /** Reads the provider again, after a refusal that says someone else changed it. */
  onReload: () => void;
}) {
  const { t } = useLingui();
  const [step, setStep] = useState<"start" | "complete">();
  const name = provider.display_name;
  const pending = provider.rotation_pending === true;
  const close = () => {
    rotation.reset();
    setStep(undefined);
  };
  const rotation = useMutation({
    mutationFn: (which: "start" | "complete") =>
      which === "start"
        ? authProviderApi.rotate(provider.slug)
        : authProviderApi.completeRotation(provider.slug),
    meta: { toast: false },
    onSuccess: (saved, which) => {
      onChanged(saved);
      setStep(undefined);
      toast.success(
        which === "start"
          ? t`The next certificate of ${name} is generated.`
          : t`The rotation of ${name} is complete.`,
      );
    },
    onError: (error) => {
      // Someone else started or completed it: show the provider as it is.
      if (
        error instanceof ApiError &&
        (error.code === "rotation_pending" || error.code === "no_rotation_pending")
      ) {
        onReload();
      }
    },
  });

  return (
    <Card aria-labelledby="certificates">
      <CardHeader titleId="certificates" title={<Trans>Certificates</Trans>} />
      <CardContent>
        <p className="text-sm text-muted-foreground">
          <Trans>
            The instance signs its requests with the current certificate's key and decrypts
            assertions encrypted to any certificate listed here. The SP metadata lists them all.
          </Trans>
        </p>
        <ul aria-label={t`SP certificates`} className="flex flex-col gap-2">
          {(provider.sp_certificates ?? []).map((certificate) => (
            <SpCertificateItem key={certificate.sha256} certificate={certificate} />
          ))}
        </ul>
        {pending ? (
          <p role="status" className="rounded-md border bg-muted p-3 text-sm">
            <Trans>
              A rotation is pending. Import the SP metadata at the identity provider again, so that
              it knows the next certificate, then complete the rotation. Until then nothing changes
              for the identity provider.
            </Trans>
            {provider.enabled ? null : (
              <>
                {" "}
                <Trans>
                  The provider is disabled, so the instance does not serve its SP metadata: enable
                  it before the identity provider imports the metadata.
                </Trans>
              </>
            )}
          </p>
        ) : null}
        <div>
          {pending ? (
            <Button variant="outline" onClick={() => setStep("complete")}>
              <KeyRoundIcon aria-hidden />
              <Trans>Complete rotation</Trans>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setStep("start")}>
              <RotateCwIcon aria-hidden />
              <Trans>Start certificate rotation</Trans>
            </Button>
          )}
        </div>
        <ConfirmDialog
          open={step === "start"}
          onOpenChange={(open) => (open ? undefined : close())}
          title={t`Start certificate rotation`}
          confirmLabel={<Trans>Generate next certificate</Trans>}
          pending={rotation.isPending}
          refusal={rotation.error}
          onConfirm={() => rotation.mutate("start")}
        >
          <p>
            <Trans>
              A new key pair is generated beside the current one, valid for three years. The SP
              metadata lists both certificates, and assertions encrypted to either are accepted, so
              sign-ins keep working while the identity provider imports the new metadata.
            </Trans>
          </p>
        </ConfirmDialog>
        <ConfirmDialog
          open={step === "complete"}
          onOpenChange={(open) => (open ? undefined : close())}
          title={t`Complete certificate rotation`}
          confirmLabel={<Trans>Complete rotation</Trans>}
          destructive
          pending={rotation.isPending}
          refusal={rotation.error}
          onConfirm={() => rotation.mutate("complete")}
        >
          <p>
            <Trans>
              The next certificate becomes current and the old key is destroyed. An identity
              provider that still encrypts assertions to the old certificate can no longer sign
              anyone in, so complete the rotation only once it has imported the new SP metadata.
              This cannot be undone.
            </Trans>
          </p>
        </ConfirmDialog>
      </CardContent>
    </Card>
  );
}

function SpCertificateItem({ certificate }: { certificate: SpCertificate }) {
  const { i18n } = useLingui();
  const expires = formatDateTime(i18n, certificate.not_after);
  return (
    <li className="flex flex-col gap-1 rounded-md border p-3">
      <span>
        {certificate.status === "current" ? (
          <Badge>
            <Trans>Current</Trans>
          </Badge>
        ) : (
          <Badge variant="muted">
            {/* Its own message: the bare "Next" is the pagination button's. */}
            <Trans context="certificate">Next</Trans>
          </Badge>
        )}
      </span>
      <code className="font-mono text-xs break-all">{certificate.sha256}</code>
      <span className="text-xs text-muted-foreground">
        <Trans>SHA-256 fingerprint, expires {expires}</Trans>
      </span>
    </li>
  );
}
