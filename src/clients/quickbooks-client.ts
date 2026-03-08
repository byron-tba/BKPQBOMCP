import dotenv from "dotenv";
import QuickBooks from "node-quickbooks";
import OAuthClient from "intuit-oauth";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import open from "open";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const client_id = process.env.QUICKBOOKS_CLIENT_ID;
const client_secret = process.env.QUICKBOOKS_CLIENT_SECRET;
const refresh_token = process.env.QUICKBOOKS_REFRESH_TOKEN;
const realm_id = process.env.QUICKBOOKS_REALM_ID;
const environment = process.env.QUICKBOOKS_ENVIRONMENT || "sandbox";
const redirect_uri =
  process.env.QUICKBOOKS_REDIRECT_URI || "http://localhost:8000/callback";

if (!client_id || !client_secret) {
  throw Error("Client ID and Client Secret must be set in environment variables");
}

class QuickbooksClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private refreshToken?: string;
  private realmId?: string;
  private readonly environment: string;
  private accessToken?: string;
  private accessTokenExpiry?: Date;
  private quickbooksInstance?: QuickBooks;
  private oauthClient: OAuthClient;
  private isAuthenticating: boolean = false;
  private redirectUri: string;

  constructor(config: {
    clientId: string;
    clientSecret: string;
    refreshToken?: string;
    realmId?: string;
    environment: string;
    redirectUri: string;
  }) {
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.refreshToken = config.refreshToken;
    this.realmId = config.realmId;
    this.environment = config.environment;
    this.redirectUri = config.redirectUri;
    this.oauthClient = new OAuthClient({
      clientId: this.clientId,
      clientSecret: this.clientSecret,
      environment: this.environment,
      redirectUri: this.redirectUri,
    });
  }

  private async startOAuthFlow(): Promise<void> {
    if (this.isAuthenticating) {
      return;
    }

    this.isAuthenticating = true;

    if (process.env.DISABLE_INTERACTIVE_OAUTH === "true" || process.env.RAILWAY_ENVIRONMENT_NAME) {
      this.isAuthenticating = false;
      throw new Error(
        "Interactive OAuth flow is disabled in this environment. Set QUICKBOOKS_REFRESH_TOKEN and QUICKBOOKS_REALM_ID."
      );
    }

    const port = Number(process.env.QUICKBOOKS_OAUTH_CALLBACK_PORT || "8000");

    return new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        if (req.url?.startsWith("/callback")) {
          try {
            const response = await this.oauthClient.createToken(req.url);
            const tokens = response.token;

            this.refreshToken = tokens.refresh_token;
            this.realmId = tokens.realmId;
            this.saveTokensToEnv();

            res.writeHead(200, { "Content-Type": "text/html" });
            res.end(`
              <html>
                <body style="
                  display: flex;
                  flex-direction: column;
                  justify-content: center;
                  align-items: center;
                  height: 100vh;
                  margin: 0;
                  font-family: Arial, sans-serif;
                  background-color: #f5f5f5;
                ">
                  <h2 style="color: #2E8B57;">Successfully connected to QuickBooks</h2>
                  <p>You can close this window now.</p>
                </body>
              </html>
            `);

            setTimeout(() => {
              server.close();
              this.isAuthenticating = false;
              resolve();
            }, 1000);
          } catch (error) {
            console.error("Error during token creation:", error);
            res.writeHead(500, { "Content-Type": "text/html" });
            res.end(`
              <html>
                <body style="
                  display: flex;
                  flex-direction: column;
                  justify-content: center;
                  align-items: center;
                  height: 100vh;
                  margin: 0;
                  font-family: Arial, sans-serif;
                  background-color: #fff0f0;
                ">
                  <h2 style="color: #d32f2f;">Error connecting to QuickBooks</h2>
                  <p>Please check the console for more details.</p>
                </body>
              </html>
            `);
            this.isAuthenticating = false;
            reject(error);
          }
        }
      });

      server.listen(port, async () => {
        const authUri = this.oauthClient
          .authorizeUri({
            scope: [OAuthClient.scopes.Accounting as string],
            state: "testState",
          })
          .toString();

        await open(authUri);
      });

      server.on("error", (error) => {
        console.error("Server error:", error);
        this.isAuthenticating = false;
        reject(error);
      });
    });
  }

  private saveTokensToEnv(): void {
    try {
      const tokenPath = path.join(__dirname, "..", "..", ".env");
      const envContent = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, "utf-8") : "";
      const envLines = envContent ? envContent.split("\n") : [];

      const updateEnvVar = (name: string, value: string) => {
        const index = envLines.findIndex((line) => line.startsWith(`${name}=`));
        if (index !== -1) {
          envLines[index] = `${name}=${value}`;
        } else {
          envLines.push(`${name}=${value}`);
        }
      };

      if (this.refreshToken) updateEnvVar("QUICKBOOKS_REFRESH_TOKEN", this.refreshToken);
      if (this.realmId) updateEnvVar("QUICKBOOKS_REALM_ID", this.realmId);

      fs.writeFileSync(tokenPath, envLines.join("\n"));
    } catch (error) {
      console.error("Failed to persist QuickBooks tokens to .env:", error);
    }
  }

  async refreshAccessToken() {
    if (!this.refreshToken) {
      await this.startOAuthFlow();

      if (!this.refreshToken) {
        throw new Error("Failed to obtain refresh token from OAuth flow");
      }
    }

    try {
      const authResponse = await this.oauthClient.refreshUsingToken(this.refreshToken);

      this.accessToken = authResponse.token.access_token;
      const expiresIn = authResponse.token.expires_in || 3600;
      this.accessTokenExpiry = new Date(Date.now() + expiresIn * 1000);

      return {
        access_token: this.accessToken,
        expires_in: expiresIn,
      };
    } catch (error: any) {
      throw new Error(`Failed to refresh Quickbooks token: ${error.message}`);
    }
  }

  async authenticate() {
    if (!this.refreshToken || !this.realmId) {
      await this.startOAuthFlow();

      if (!this.refreshToken || !this.realmId) {
        throw new Error("Failed to obtain required tokens from OAuth flow");
      }
    }

    const now = new Date();
    if (!this.accessToken || !this.accessTokenExpiry || this.accessTokenExpiry <= now) {
      const tokenResponse = await this.refreshAccessToken();
      this.accessToken = tokenResponse.access_token;
    }

    this.quickbooksInstance = new QuickBooks(
      this.clientId,
      this.clientSecret,
      this.accessToken,
      false,
      this.realmId!,
      this.environment === "sandbox",
      false,
      null,
      "2.0",
      this.refreshToken
    );

    return this.quickbooksInstance;
  }

  getQuickbooks() {
    if (!this.quickbooksInstance) {
      throw new Error("Quickbooks not authenticated. Call authenticate() first");
    }
    return this.quickbooksInstance;
  }
}

export const quickbooksClient = new QuickbooksClient({
  clientId: client_id,
  clientSecret: client_secret,
  refreshToken: refresh_token,
  realmId: realm_id,
  environment,
  redirectUri: redirect_uri,
});