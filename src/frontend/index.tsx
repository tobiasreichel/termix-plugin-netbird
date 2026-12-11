import { Waypoints } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  useToast,
  useTranslation,
  type PluginHostRecord,
  type TabProps,
  type TermixApp,
} from "@termix-ssh/plugin-sdk/frontend";
import {
  Button,
  EmptyState,
  FormFooter,
  InlineView,
  ListRow,
  ListRowAction,
  LoadingState,
  NumberField,
  PanelList,
  PanelSearch,
  PanelShell,
  RefreshButton,
  SecretField,
  StatusBadge,
  TextField,
} from "@termix-ssh/plugin-sdk/ui";

const TAB_ID = "netbird";

interface ConnectionView {
  apiUrl: string;
  hasToken: boolean;
  sshPort: number;
  sshUsername: string;
}

interface PeerRow {
  id: string;
  name: string;
  ip: string;
  connected: boolean;
  hostId: number | null;
}

interface SyncResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

interface ServerNode {
  installed: boolean;
  registered: boolean;
  connected: boolean;
  daemonStatus: string | null;
  ip: string | null;
  fqdn: string | null;
  hasSetupKey: boolean;
}

function failureMessage(
  error: unknown,
  translate: (key: string) => string,
): string {
  const data =
    error && typeof error === "object"
      ? ((error as { response?: { data?: unknown }; data?: unknown }).response
          ?.data ?? (error as { data?: unknown }).data)
      : null;
  if (!data || typeof data !== "object") return translate("node.errors.failed");
  const body = data as { detail?: unknown; error?: unknown };
  if (typeof body.detail === "string" && body.detail.trim()) return body.detail;
  if (typeof body.error === "string" && body.error) {
    const key = `node.errors.${body.error}`;
    const translated = translate(key);
    if (translated !== key) return translated;
  }
  return translate("node.errors.failed");
}

function netbirdBlock(host: PluginHostRecord): Record<string, unknown> | null {
  const settings = host.pluginSettings;
  if (!settings || typeof settings !== "object") return null;
  // The shell hands a plugin its own host settings, not a map of every plugin.
  if ("peerId" in settings || "online" in settings) return settings;
  const nested = settings.netbird;
  if (!nested || typeof nested !== "object") return null;
  return nested as Record<string, unknown>;
}

function failedCompletely(data: SyncResult): boolean {
  return data.failed > 0 && data.created === 0 && data.updated === 0;
}

function createTab(app: TermixApp) {
  return function NetbirdTab({ isVisible }: TabProps) {
    const { t } = useTranslation();
    const toast = useToast();

    const [connection, setConnection] = useState<ConnectionView | null>(null);
    const [peers, setPeers] = useState<PeerRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [working, setWorking] = useState(false);

    const [apiUrl, setApiUrl] = useState("https://api.netbird.io");
    const [token, setToken] = useState("");
    const [sshPort, setSshPort] = useState(22);
    const [sshUsername, setSshUsername] = useState("root");
    const [serverNode, setServerNode] = useState<ServerNode | null>(null);
    const [canRegister, setCanRegister] = useState(false);
    const [setupKey, setSetupKey] = useState("");
    const [nodeHostname, setNodeHostname] = useState("");
    const [registering, setRegistering] = useState(false);

    const load = async () => {
      try {
        try {
          setCanRegister(await app.hasPermission("node"));
        } catch {
          setCanRegister(false);
        }
        try {
          const listed = await app.api.get<ServerNode>("/node");
          if (typeof listed.data?.installed === "boolean") {
            setServerNode(listed.data);
          }
        } catch {
          setServerNode(null);
        }
        const { data } = await app.api.get<ConnectionView>("/connection");
        setConnection(data);
        setApiUrl(data.apiUrl);
        setSshPort(data.sshPort);
        setSshUsername(data.sshUsername);
        setToken("");
        if (!data.hasToken) {
          setPeers([]);
          setFailed(false);
          return;
        }
        const listed = await app.api.get<{ peers: PeerRow[] }>("/peers");
        setPeers(listed.data.peers);
        setFailed(false);
      } catch {
        setFailed(true);
      } finally {
        setLoading(false);
      }
    };

    useEffect(() => {
      if (!isVisible) return;
      void load();
    }, [isVisible]);

    const filtered = useMemo(() => {
      const q = query.trim().toLowerCase();
      if (!q) return peers;
      return peers.filter((peer) => {
        const hay = `${peer.name} ${peer.ip}`.toLowerCase();
        return hay.includes(q);
      });
    }, [peers, query]);

    const saveConnection = async () => {
      setSaving(true);
      try {
        const body: Record<string, unknown> = {
          apiUrl: apiUrl.trim(),
          sshPort,
          sshUsername: sshUsername.trim(),
        };
        if (token.trim()) body.token = token.trim();
        await app.api.put("/connection", body);
        setSettingsOpen(false);
        setToken("");
        toast.success(t("toast.saved"));
        setLoading(true);
        await load();
      } catch {
        toast.error(t("toast.saveFailed"));
      } finally {
        setSaving(false);
      }
    };

    const onSave = (event: FormEvent) => {
      event.preventDefault();
      void saveConnection();
    };

    const syncAll = async () => {
      setWorking(true);
      try {
        const { data } = await app.api.post<SyncResult>("/sync");
        if (failedCompletely(data)) {
          toast.error(
            t("toast.syncFailedReason", {
              reason: data.errors[0] ?? t("toast.syncFailed"),
            }),
          );
        } else {
          toast.success(
            t("toast.synced", { created: data.created, updated: data.updated }),
          );
        }
        await load();
      } catch {
        toast.error(t("toast.syncFailed"));
      } finally {
        setWorking(false);
      }
    };

    const registerServer = async (event: FormEvent) => {
      event.preventDefault();
      setRegistering(true);
      try {
        const body: Record<string, string> = {};
        if (setupKey.trim()) body.setupKey = setupKey.trim();
        if (nodeHostname.trim()) body.hostname = nodeHostname.trim();
        const { data } = await app.api.post<ServerNode>("/node", body);
        setServerNode(data);
        setSetupKey("");
        toast.success(t("node.registered"));
      } catch (error) {
        toast.error(failureMessage(error, t));
      } finally {
        setRegistering(false);
      }
    };

    const importPeer = async (peer: PeerRow) => {
      setWorking(true);
      try {
        const { data } = await app.api.post<SyncResult>("/import", {
          peerIds: [peer.id],
        });
        if (failedCompletely(data)) {
          toast.error(
            t("toast.importFailedReason", {
              reason: data.errors[0] ?? t("toast.importFailed"),
            }),
          );
        } else {
          toast.success(t("toast.imported", { created: data.created }));
        }
        await load();
      } catch {
        toast.error(t("toast.importFailed"));
      } finally {
        setWorking(false);
      }
    };

    const configured = connection?.hasToken === true;

    return (
      <>
        <PanelShell
          icon={<Waypoints className="size-4" />}
          title={t("tab.title")}
          docs="index"
          toolbar={
            <div className="flex w-full items-center gap-2">
              <PanelSearch
                value={query}
                onChange={setQuery}
                placeholder={t("tab.search")}
              />
              <RefreshButton
                label={t("tab.refresh")}
                loading={loading}
                onClick={() => {
                  setLoading(true);
                  void load();
                }}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setSettingsOpen(true)}
              >
                {t("tab.connection")}
              </Button>
              <Button
                type="button"
                disabled={!configured || working}
                onClick={() => void syncAll()}
              >
                {t("tab.sync")}
              </Button>
            </div>
          }
        >
          {serverNode ? (
            <div className="flex flex-col gap-3 border-b px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">{t("node.title")}</span>
                <StatusBadge tone={serverNode.connected ? "ok" : "idle"}>
                  {serverNode.connected
                    ? t("node.connected")
                    : serverNode.installed
                      ? t("node.notRegistered")
                      : t("node.notInstalled")}
                </StatusBadge>
                {serverNode.fqdn ? (
                  <span className="text-muted-foreground text-xs">
                    {serverNode.fqdn}
                  </span>
                ) : null}
                {serverNode.ip ? (
                  <span className="text-muted-foreground text-xs">
                    {serverNode.ip}
                  </span>
                ) : null}
              </div>
              {canRegister ? (
                <form className="flex flex-col gap-3" onSubmit={registerServer}>
                  <SecretField
                    label={t("node.setupKey")}
                    hint={
                      serverNode.hasSetupKey
                        ? `${t("node.setupKeySaved")} ${t("node.setupKeyHint")}`
                        : t("node.setupKeyHint")
                    }
                    value={setupKey}
                    onChange={setSetupKey}
                  />
                  <TextField
                    label={t("node.hostname")}
                    hint={t("node.hostnameHint")}
                    value={nodeHostname}
                    onChange={setNodeHostname}
                    placeholder="termix"
                  />
                  <Button type="submit" disabled={registering || working}>
                    {t("node.register")}
                  </Button>
                </form>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t("node.hint")}
                </p>
              )}
            </div>
          ) : null}
          {loading ? (
            <LoadingState />
          ) : !configured ? (
            <EmptyState
              icon={Waypoints}
              title={t("tab.notConfigured")}
              hint={t("tab.notConfiguredHint")}
              action={
                <Button type="button" onClick={() => setSettingsOpen(true)}>
                  {t("tab.connection")}
                </Button>
              }
            />
          ) : failed ? (
            <EmptyState title={t("tab.error")} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Waypoints}
              title={query ? t("tab.noResults") : t("tab.empty")}
              hint={query ? undefined : t("tab.emptyHint")}
            />
          ) : (
            <PanelList>
              {filtered.map((peer, index) => (
                <ListRow
                  key={peer.id}
                  stripe={index}
                  title={peer.name}
                  meta={peer.ip || t("tab.noIp")}
                  trailing={
                    <StatusBadge tone={peer.connected ? "ok" : "idle"}>
                      {peer.connected
                        ? t("status.online")
                        : t("status.offline")}
                    </StatusBadge>
                  }
                  actions={
                    peer.hostId ? (
                      <span className="text-muted-foreground text-xs">
                        {t("tab.imported")}
                      </span>
                    ) : (
                      <ListRowAction
                        label={t("tab.import")}
                        disabled={!peer.ip || working}
                        onClick={() => void importPeer(peer)}
                      >
                        {t("tab.import")}
                      </ListRowAction>
                    )
                  }
                />
              ))}
            </PanelList>
          )}
        </PanelShell>

        <InlineView
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          title={t("form.title")}
          footer={
            <FormFooter
              onCancel={() => setSettingsOpen(false)}
              onSave={() => void saveConnection()}
              saveLabel={t("form.save")}
              saving={saving}
              form="netbird-connection-form"
              saveType="submit"
            />
          }
        >
          <form
            id="netbird-connection-form"
            className="flex flex-col gap-3 p-4"
            onSubmit={onSave}
          >
            <TextField
              label={t("form.apiUrl")}
              hint={t("form.apiUrlHint")}
              value={apiUrl}
              onChange={setApiUrl}
              placeholder="https://api.netbird.io"
            />
            <SecretField
              label={t("form.token")}
              hint={
                connection?.hasToken
                  ? `${t("form.tokenSaved")} ${t("form.tokenHint")}`
                  : t("form.tokenHint")
              }
              value={token}
              onChange={setToken}
            />
            <NumberField
              label={t("form.sshPort")}
              hint={t("form.sshPortHint")}
              value={sshPort}
              min={1}
              max={65535}
              onChange={setSshPort}
            />
            <TextField
              label={t("form.sshUsername")}
              hint={t("form.sshUsernameHint")}
              value={sshUsername}
              onChange={setSshUsername}
            />
          </form>
        </InlineView>
      </>
    );
  };
}

export function activate(app: TermixApp): void {
  app.registerRailItem({
    id: TAB_ID,
    icon: Waypoints,
    titleKey: "tab.title",
    kind: "tab",
    permission: "use",
  });
  app.registerTab(TAB_ID, createTab(app), {
    icon: Waypoints,
    titleKey: "tab.title",
    singleton: true,
    hostless: true,
  });
  app.registerHostStatusIndicator({
    id: "online",
    when: (host) => {
      const block = netbirdBlock(host);
      return typeof block?.peerId === "string" && block.peerId !== "";
    },
    useValue: (host) => {
      const { t } = useTranslation();
      const online = netbirdBlock(host)?.online === true;
      return {
        shape: "dot",
        tone: online ? "good" : "muted",
        label: online ? t("status.online") : t("status.offline"),
      };
    },
  });
}
