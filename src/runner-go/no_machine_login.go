package main

import "strings"

// noMachineLoginCapabilityV1 declares that this runner honours ClaimedSession.NoMachineLogin and NoMachineSetup. The
// control plane lets a member open their own runner to a team only once it does.
const noMachineLoginCapabilityV1 = "no-machine-login/v1"

// besideOthersLogin reports whether an engine started for job finds a login its requester may not use in the folder it
// starts in: the claim names no folder of theirs in folderVar, so the engine runs on a key, in the machine's own. Some of
// the engines send whatever login is stored there as they start, and spend it, whatever key they run on.
func (job *ClaimedSession) besideOthersLogin(folderVar string) bool {
	return job.NoMachineLogin && strings.TrimSpace(job.Agent.Env[folderVar]) == ""
}

// claudeProviderGivenVar is in the env of a claim for Claude Code on a key beside logins its requester may not use (apiserver
// runner-logins.ts onKeyBesideOthers). The CLI then runs on what it is handed alone: on no login in its folder, and by no
// provider, endpoint or key that a settings file names.
const claudeProviderGivenVar = "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST"

// claudeNetworkVars are how a machine says what the connections of Claude Code and of the tools it runs go through: the proxies,
// and the certificates to trust. Neither a certificate and key of the machine's own, which may be a person's, nor what turns
// the verifying off, nor git's configuration, which is what keeps a read-only session from pushing (readOnlySessionGitEnv).
var claudeNetworkVars = strings.Fields(`
	HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy CLAUDE_CODE_PROXY_RESOLVES_HOSTS
	npm_config_proxy npm_config_https_proxy npm_config_noproxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY YARN_HTTP_PROXY
	YARN_HTTPS_PROXY DOCKER_HTTP_PROXY DOCKER_HTTPS_PROXY GLOBAL_AGENT_HTTP_PROXY ELECTRON_GET_USE_PROXY
	CLOUDSDK_PROXY_ADDRESS CLOUDSDK_PROXY_PORT CLOUDSDK_PROXY_TYPE

	NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR NIX_SSL_CERT_FILE CLAUDE_CODE_CERT_STORE CURL_CA_BUNDLE REQUESTS_CA_BUNDLE
	GIT_SSL_CAINFO GIT_SSL_CAPATH GIT_PROXY_SSL_CAINFO AWS_CA_BUNDLE CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE PIP_CERT UV_NATIVE_TLS
	HTTPLIB2_CA_CERTS GRPC_DEFAULT_SSL_ROOTS_FILE_PATH CARGO_HTTP_CAINFO DENO_CERT DENO_TLS_CA_STORE HEX_CACERTS_PATH`)

// claudeNetworkEnv is env, the whole environment of a claude started with agentEnv, with the ones among them that the settings.json
// it finds sets. With its provider given the CLI passes over each of those as well (measured on 2.1.357), and a machine that says
// them only there reaches nothing without.
func claudeNetworkEnv(env []string, agentEnv map[string]string) []string {
	dir, err := claudeSessionAccountDir(agentEnv, "")
	if err != nil || agentEnv[claudeProviderGivenVar] == "" {
		return env
	}
	settings := claudeSettingsEnv(dir)
	for _, key := range claudeNetworkVars {
		if _, set := agentEnv[key]; !set && settings[key] != "" {
			env = envWithValue(env, key, settings[key])
		}
	}
	return env
}
