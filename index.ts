#!/usr/bin/env node

import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);




import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

const SUITECRM_URL =
  process.env.SUITECRM_URL || "";
const SUITECRM_USERNAME = process.env.SUITECRM_USERNAME || "MCP-API-User";
const SUITECRM_PASSWORD =
  process.env.SUITECRM_PASSWORD || "";
const SUITECRM_CLIENT_ID =
  process.env.SUITECRM_CLIENT_ID || "";
const SUITECRM_CLIENT_SECRET =
  process.env.SUITECRM_CLIENT_SECRET || "";

if (
  !SUITECRM_URL ||
  !SUITECRM_USERNAME ||
  !SUITECRM_PASSWORD ||
  !SUITECRM_CLIENT_ID ||
  !SUITECRM_CLIENT_SECRET
) {
  console.error("Error: Required environment variables missing");
  console.error(
    "Please set: SUITECRM_URL, SUITECRM_USERNAME, SUITECRM_PASSWORD, SUITECRM_CLIENT_ID, SUITECRM_CLIENT_SECRET"
  );
  process.exit(1);
}

function logToFile(message: string): void {
  const logFilePath = path.join(__dirname, "server.log");
  const timestamp = new Date().toISOString();
  fs.appendFileSync(logFilePath, `${timestamp}: ${message}\n`);
}

function logRequestError(url: string, error: any, response?: Response): void {
  const timestamp = new Date().toISOString();
  const logMessage = [
    `${timestamp}: API Request Error:`,
    `URL: ${url}`,
    `Error: ${error instanceof Error ? error.message : String(error)}`,
    response ? `Status: ${response.status}` : "",
    error instanceof Error ? `Stack: ${error.stack}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  fs.appendFileSync(path.join(__dirname, "server.log"), logMessage + "\n\n");
}

// Helper function to sanitize attributes by filtering out read-only and non-scalar values
function sanitizeAttributes(
  attributes: Record<string, any>
): Record<string, any> {
  const excludedKeys = [
    "id",
    "lead_id",
    "date_entered",
    "date_modified",
    "modified_user_id",
    "created_by",
    "created_by_name",
  ];
  const result: Record<string, any> = {};
  for (const key in attributes) {
    if (excludedKeys.includes(key)) continue;
    const value = attributes[key];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      result[key] = value;
    }
  }
  return result;
}

export class SuiteCRMClient {
  private baseUrl: string;
  private username: string;
  private password: string;
  private clientId: string;
  private clientSecret: string;

  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private tokenExpiry: number = 0;

  constructor(
    baseUrl: string,
    username: string,
    password: string,
    clientId: string,
    clientSecret: string
  ) {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
    this.username = username;
    this.password = password;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
  }

  private async makeRequest(
    method: string,
    endpoint: string,
    options: {
      body?: any;
      queryParams?: Record<string, string>;
      headers?: Record<string, string>;
    } = {}
  ): Promise<any> {
    const url = new URL(endpoint, this.baseUrl);
    if (options.queryParams) {
      Object.entries(options.queryParams).forEach(([key, value]) => {
        url.searchParams.append(key, value);
      });
    }

    const requestDetails = {
      timestamp: new Date().toISOString(),
      method,
      url: url.toString(),
      headers: options.headers || {},
      body: options.body,
    };

    logToFile(`API Request:\n${JSON.stringify(requestDetails, null, 2)}`);

    try {
      const response = await fetch(url.toString(), {
        method,
        headers: {
          "Content-Type": "application/vnd.api+json",
          Accept: "application/vnd.api+json",
          ...options.headers,
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });

      const responseBody = await response.text();
      const responseDetails = {
        timestamp: new Date().toISOString(),
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        body: responseBody,
      };

      logToFile(`API Response:\n${JSON.stringify(responseDetails, null, 2)}`);

      if (!response.ok) {
        throw new Error(`Request failed: ${responseBody}`);
      }

      return responseBody ? JSON.parse(responseBody) : null;
    } catch (error) {
      logRequestError(url.toString(), error);
      throw error;
    }
  }

  private async ensureAuthenticated(): Promise<string> {
    const now = Date.now();
    if (!this.accessToken || now >= this.tokenExpiry) {
      if (this.refreshToken && now < this.tokenExpiry + 3600000) {
        await this.refreshAccessToken();
      } else {
        await this.login();
      }
    }
    return this.accessToken!;
  }

  private async login(): Promise<void> {
    const endpoint = "Api/access_token";
    const requestBody = {
      grant_type: "password",
      client_id: this.clientId,
      client_secret: this.clientSecret,
      username: this.username,
      password: this.password,
      scope: "",
    };

    logToFile(`LOGIN REQUEST: ${this.baseUrl + endpoint}`);
    logToFile(`REQUEST BODY: ${JSON.stringify(requestBody, null, 2)}`);

    try {
      const headers = { "Content-Type": "application/vnd.api+json" };
      const response = await this.makeRequest("POST", endpoint, {
        headers,
        body: requestBody,
      });
      if (response.access_token) {
        this.accessToken = response.access_token;
        this.refreshToken = response.refresh_token;
        this.tokenExpiry = Date.now() + response.expires_in * 1000;
        logToFile("Login successful, token obtained");
      } else {
        throw new Error(`Authentication failed: ${JSON.stringify(response)}`);
      }
    } catch (error) {
      logRequestError(this.baseUrl + endpoint, error);
      throw error;
    }
  }

  private async refreshAccessToken(): Promise<void> {
    const endpoint = "Api/access_token";
    const requestBody = {
      grant_type: "refresh_token",
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
      scope: "",
    };

    logToFile(`REFRESH TOKEN REQUEST: ${this.baseUrl + endpoint}`);
    logToFile(`REQUEST BODY: ${JSON.stringify(requestBody, null, 2)}`);

    try {
      const headers = { "Content-Type": "application/vnd.api+json" };
      const response = await this.makeRequest("POST", endpoint, {
        headers,
        body: requestBody,
      });
      if (response.access_token) {
        this.accessToken = response.access_token;
        this.refreshToken = response.refresh_token;
        this.tokenExpiry = Date.now() + response.expires_in * 1000;
      } else {
        await this.login();
      }
    } catch (error) {
      await this.login();
    }
  }

  async getAvailableModules(): Promise<any> {
    const accessToken = await this.ensureAuthenticated();
    return this.makeRequest("GET", "Api/V8/meta/modules", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  async getEntryList(
    module_name: string,
    filter: Record<string, any> = {},
    sort: string = "",
    page: number = 1,
    pageSize: number = 20,
    fields: string[] = []
  ): Promise<any> {
    const accessToken = await this.ensureAuthenticated();
    const queryParams: Record<string, string> = {
      "page[size]": String(pageSize),
      "page[number]": String(page),
    };

    if (Object.keys(filter).length > 0) {
      const operator = filter.operator;
      delete filter.operator;

      if (operator) {
        queryParams["filter[operator]"] = operator;
      }

      Object.entries(filter).forEach(([key, value]) => {
        if (typeof value === "object" && value !== null) {
          Object.entries(value).forEach(([op, val]) => {
            queryParams[`filter[${key}][${op}]`] = String(val);
          });
        } else {
          queryParams[`filter[${key}][eq]`] = String(value);
        }
      });
    }

    if (sort) {
      queryParams.sort = sort;
    }

    if (fields.length > 0) {
      queryParams[`fields[${module_name}]`] = fields.join(",");
    }

    return this.makeRequest("GET", `Api/V8/module/${module_name}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      queryParams,
    });
  }

  async getEntry(
    module_name: string,
    id: string,
    fields: string[] = []
  ): Promise<any> {
    let endpoint = `Api/V8/module/${module_name}/${id}`;
    if (fields.length > 0) {
      endpoint += `?fields[${module_name}]=${fields.join(",")}`;
    }
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    return this.makeRequest("GET", endpoint, { headers });
  }

  async setEntry(
    module_name: string,
    attributes: Record<string, any>,
    relationships: Record<string, any> = {}
  ): Promise<any> {
    const endpoint = "Api/V8/module";
    const accessToken = await this.ensureAuthenticated();
    const requestBody: any = {
      data: {
        type: module_name,
        attributes: attributes,
      },
    };
    if (Object.keys(relationships).length > 0) {
      requestBody.data.relationships = {};
      for (const [relationshipName, relationshipData] of Object.entries(
        relationships
      )) {
        requestBody.data.relationships[relationshipName] = {
          data: relationshipData.data
            ? relationshipData.data
            : relationshipData,
        };
      }
    }
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    return this.makeRequest("POST", endpoint, { headers, body: requestBody });
  }

  async updateEntry(
    module_name: string,
    id: string,
    attributes: Record<string, any>,
    relationships: Record<string, any> = {}
  ): Promise<any> {
    const endpoint = "Api/V8/module";
    const accessToken = await this.ensureAuthenticated();
    const requestBody: any = {
      data: {
        type: module_name,
        id: id,
        attributes: attributes,
      },
    };
    if (Object.keys(relationships).length > 0) {
      requestBody.data.relationships = {};
      for (const [relationshipName, relationshipData] of Object.entries(
        relationships
      )) {
        requestBody.data.relationships[relationshipName] = {
          data: relationshipData.data
            ? relationshipData.data
            : relationshipData,
        };
      }
    }
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    return this.makeRequest("PATCH", endpoint, { headers, body: requestBody });
  }

  async deleteEntry(module_name: string, id: string): Promise<any> {
    const endpoint = `Api/V8/module/${module_name}/${id}`;
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    return this.makeRequest("DELETE", endpoint, { headers });
  }

  async getRelationships(
    module_name: string,
    id: string,
    relationship_name: string,
    page: number = 1,
    pageSize: number = 20
  ): Promise<any> {
    const endpoint = `Api/V8/module/${module_name}/${id}/relationships/${relationship_name}`;
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    const queryParams = {
      "page[size]": String(pageSize),
      "page[number]": String(page),
    };
    return this.makeRequest("GET", endpoint, { headers, queryParams });
  }

  async setRelationship(
    module_name: string,
    id: string,
    relationship_name: string,
    related_data:
      | Array<{ type: string; id: string }>
      | { type: string; id: string }
  ): Promise<any> {
    const endpoint = `Api/V8/module/${module_name}/${id}/relationships/${relationship_name}`;
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    const requestBody = { data: related_data };
    return this.makeRequest("POST", endpoint, { headers, body: requestBody });
  }

  async getModuleFields(module_name: string): Promise<any> {
    const endpoint = `Api/V8/meta/fields/${module_name}`;
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    return this.makeRequest("GET", endpoint, { headers });
  }

  async fetchRelatedFieldValues(
    module_name: string,
    record_id: string,
    relationship_name: string,
    attribute_name: string
  ): Promise<string[]> {
    const response = await this.getRelationships(
      module_name,
      record_id,
      relationship_name
    );
    return response.data.map((item: any) =>
      item.attributes[attribute_name].toLowerCase()
    );
  }

  async getFieldOptions(
    module_name: string,
    field_name: string
  ): Promise<string[]> {
    const response = await this.getModuleFields(module_name);

    const field = response.data?.attributes?.fields?.[field_name];

    if (field?.options) {
      return Object.keys(field.options);
    }

    return [];
  }

  async updateRelationship(
    sourceModule: string,
    sourceId: string,
    relationship: string,
    targetType: string,
    targetId: string
  ): Promise<void> {
    const endpoint = `Api/V8/module/${sourceModule}/${sourceId}/relationships/${relationship}`;
    const accessToken = await this.ensureAuthenticated();
    const headers = {
      "Content-Type": "application/vnd.api+json",
      Accept: "application/vnd.api+json",
      Authorization: `Bearer ${accessToken}`,
    };
    const body = {
      data: {
        type: targetType,
        id: targetId,
      },
    };

    return this.makeRequest("POST", endpoint, { headers, body });
  }

  async listModuleLinkAndRelateFields(moduleName: string) {
    try {
      const accessToken = await this.ensureAuthenticated();

      const url = `Api/V8/meta/fields/${moduleName}`;

      const response = await this.makeRequest("GET", url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      const fieldsMetadata = response.data || response;

      const filteredFields = Object.entries(fieldsMetadata).filter(
        ([_fieldName, fieldDef]: [string, any]) => {
          return fieldDef.type === "link" || fieldDef.type === "relate";
        }
      );

      return {
        fullMetadata: response,
        filteredFields,
      };
    } catch (error) {
      console.error(`Error fetching fields for module ${moduleName}:`, error);
      throw error; // Re-throw the error to be handled by the caller
    }
  }

  // Add module property getters
  get Accounts() {
    return new SuiteCRMModule(this, "Accounts");
  }
  get Contacts() {
    return new SuiteCRMModule(this, "Contacts");
  }
  get Leads() {
    return new SuiteCRMModule(this, "Leads");
  }
  get Opportunities() {
    return new SuiteCRMModule(this, "Opportunities");
  }
  // Add other modules as needed...
}

class SuiteCRMModule {
  private client: SuiteCRMClient;
  private moduleName: string;

  constructor(client: SuiteCRMClient, moduleName: string) {
    this.client = client;
    this.moduleName = moduleName;
  }

  // Get available fields for this module
  async getFields(): Promise<string[]> {
    // Get a single record to extract field names from attributes
    const response = await this.client.getEntryList(
      this.moduleName,
      {},
      "",
      1,
      1
    );
    if (response.data?.[0]?.attributes) {
      return Object.keys(response.data[0].attributes);
    }
    return [];
  }

  // Create record with attributes
  async create(attributes: Record<string, any>): Promise<any> {
    return this.client.setEntry(this.moduleName, attributes);
  }

  // Get records with filtering, sorting and field selection
  async get(
    options: {
      fields?: string[];
      sort?: string;
      filters?: Record<string, any>;
    } = {}
  ): Promise<any> {
    return this.client.getEntryList(
      this.moduleName,
      options.filters || {},
      options.sort || "",
      1,
      20,
      options.fields || []
    );
  }

  // Get all records with pagination
  async getAll(pageSize: number = 100): Promise<any[]> {
    const firstPage = await this.client.getEntryList(
      this.moduleName,
      {},
      "",
      1,
      1
    );
    const totalPages = Math.ceil(firstPage.meta["total-count"] / pageSize);

    const results: any[] = [];
    for (let page = 1; page <= totalPages; page++) {
      const response = await this.client.getEntryList(
        this.moduleName,
        {},
        "",
        page,
        pageSize
      );
      results.push(...response.data);
    }
    return results;
  }

  // Update record
  async update(id: string, attributes: Record<string, any>): Promise<any> {
    return this.client.updateEntry(this.moduleName, id, attributes);
  }

  // Delete record
  async delete(id: string): Promise<any> {
    return this.client.deleteEntry(this.moduleName, id);
  }

  // Get relationships
  async getRelationship(id: string, relatedModule: string): Promise<any> {
    return this.client.getRelationships(
      this.moduleName,
      id,
      relatedModule.toLowerCase()
    );
  }

  // Create relationship
  async createRelationship(
    id: string,
    relatedModule: string,
    relatedId: string
  ): Promise<any> {
    return this.client.setRelationship(
      this.moduleName,
      id,
      relatedModule.toLowerCase(),
      {
        type: relatedModule,
        id: relatedId,
      }
    );
  }
}

const suiteCRMClient = new SuiteCRMClient(
  SUITECRM_URL,
  SUITECRM_USERNAME,
  SUITECRM_PASSWORD,
  SUITECRM_CLIENT_ID,
  SUITECRM_CLIENT_SECRET
);

const GetAvailableModulesSchema = z.object({});

const GetEntryListSchema = z.object({
  module_name: z.string().describe("The name of the module to query"),
  filter: z.record(z.any()).optional().describe("JSON API filter criteria"),
  sort: z
    .string()
    .optional()
    .describe("Sort criteria (e.g., '-date_entered' for descending)"),
  page: z.number().optional().describe("Page number (pagination)"),
  page_size: z.number().optional().describe("Number of records per page"),
  fields: z.array(z.string()).optional().describe("List of fields to select"),
});

const GetEntrySchema = z.object({
  module_name: z.string().describe("The name of the module to query"),
  id: z.string().describe("The ID of the record to retrieve"),
  fields: z.array(z.string()).optional().describe("List of fields to select"),
});

const SetEntrySchema = z.object({
  module_name: z
    .string()
    .describe("The name of the module to create a record in"),
  attributes: z
    .record(z.any())
    .describe("Object containing field names and values"),
  relationships: z
    .record(z.any())
    .optional()
    .describe("Object containing relationships"),
});

const UpdateEntrySchema = z.object({
  module_name: z
    .string()
    .describe("The name of the module to update a record in"),
  id: z.string().describe("The ID of the record to update"),
  attributes: z
    .record(z.any())
    .describe("Object containing field names and values to update"),
  relationships: z
    .record(z.any())
    .optional()
    .describe("Object containing relationships to update"),
});

const DeleteEntrySchema = z.object({
  module_name: z
    .string()
    .describe("The name of the module to delete a record from"),
  id: z.string().describe("The ID of the record to delete"),
});

const GetRelationshipsSchema = z.object({
  module_name: z.string().describe("The name of the module"),
  id: z.string().describe("The ID of the record"),
  relationship_name: z.string().describe("The relationship link field name"),
  page: z.number().optional().describe("Page number (pagination)"),
  page_size: z.number().optional().describe("Number of records per page"),
});

const SetRelationshipSchema = z.object({
  module_name: z.string().describe("The name of the module"),
  id: z.string().describe("The ID of the record"),
  relationship_name: z.string().describe("The relationship link field name"),
  related_data: z
    .union([
      z.array(z.object({ type: z.string(), id: z.string() })),
      z.object({ type: z.string(), id: z.string() }),
    ])
    .describe("Related records data in JSON API format"),
});

const GetModuleFieldsSchema = z.object({
  module_name: z.string().describe("The name of the module to get fields for"),
});

interface ToolSchema {
  type: string;
  properties: Record<string, unknown>;
  required?: string[];
}

function createToolSchema(
  schema: z.ZodObject<any, any, any>
): Tool["inputSchema"] {
  const jsonSchema = zodToJsonSchema(schema, { target: "openApi3" });

  return {
    type: "object",
    properties: (jsonSchema as any).properties || {},
    ...((jsonSchema as any).required
      ? { required: (jsonSchema as any).required }
      : {}),
  };
}

const BASE_API_TOOLS: Tool[] = [
  {
    name: "get_available_modules",
    description:
      "Retrieve a list of all available modules in the SuiteCRM instance",
    inputSchema: createToolSchema(GetAvailableModulesSchema),
  },
  {
    name: "get_entry_list",
    description:
      "Get a list of records from a specific module with optional filtering and pagination",
    inputSchema: createToolSchema(GetEntryListSchema),
  },
  {
    name: "get_entry",
    description: "Get a specific record by ID from a module",
    inputSchema: createToolSchema(GetEntrySchema),
  },
  {
    name: "set_entry",
    description: "Create a new record in a module",
    inputSchema: createToolSchema(SetEntrySchema),
  },
  {
    name: "update_entry",
    description: "Update an existing record in a module",
    inputSchema: createToolSchema(UpdateEntrySchema),
  },
  {
    name: "delete_entry",
    description: "Delete a record from a module",
    inputSchema: createToolSchema(DeleteEntrySchema),
  },
  {
    name: "get_relationships",
    description: "Get related records for a specific record",
    inputSchema: createToolSchema(GetRelationshipsSchema),
  },
  {
    name: "set_relationship",
    description: "Create relationships between records",
    inputSchema: createToolSchema(SetRelationshipSchema),
  },
  {
    name: "get_module_fields",
    description: "Get field definitions for a specific module",
    inputSchema: createToolSchema(GetModuleFieldsSchema),
  },
];

const CreateLeadSchema = z.object({
  first_name: z.string().describe("First name of the lead"),
  last_name: z.string().describe("Last name of the lead"),
  title: z.string().optional().describe("Job title"),
  company: z.string().optional().describe("Company name"),
  email: z.string().optional().describe("Email address"),
  phone_work: z.string().optional().describe("Work phone number"),
  phone_mobile: z.string().optional().describe("Mobile phone number"),
  lead_source: z
    .string()
    .optional()
    .describe("Source of the lead (e.g., 'Web', 'Cold Call', 'Trade Show')"),
  status: z
    .string()
    .optional()
    .describe(
      "Lead status (e.g., 'New', 'Assigned', 'In Process', 'Converted')"
    ),
  description: z
    .string()
    .optional()
    .describe("Additional notes about the lead"),
  assigned_user_id: z
    .string()
    .optional()
    .describe("ID of the user to assign this lead to"),
});

const SearchLeadsSchema = z.object({
  search_term: z
    .string()
    .optional()
    .describe("Text to search for in lead name, email, or company"),
  status: z.string().optional().describe("Filter by lead status"),
  lead_source: z.string().optional().describe("Filter by lead source"),
  assigned_user_id: z.string().optional().describe("Filter by assigned user"),
  created_after: z
    .string()
    .optional()
    .describe("Filter leads created after this date (YYYY-MM-DD)"),
  created_before: z
    .string()
    .optional()
    .describe("Filter leads created before this date (YYYY-MM-DD)"),
  limit: z
    .number()
    .optional()
    .default(20)
    .describe("Maximum number of results to return"),
  offset: z
    .number()
    .optional()
    .default(0)
    .describe("Starting offset for pagination"),
});

const UpdateLeadStatusSchema = z.object({
  lead_id: z.string().describe("ID of the lead to update"),
  status: z.string().describe("New status for the lead"),
  description: z.string().optional().describe("Notes about the status change"),
});

const AssignLeadSchema = z.object({
  lead_id: z.string().describe("ID of the lead to assign"),
  user_id: z.string().describe("ID of the user to assign the lead to"),
  send_notification: z
    .boolean()
    .optional()
    .default(true)
    .describe("Whether to send notification to the user"),
});

const ConvertLeadSchema = z.object({
  lead_id: z.string().describe("ID of the lead to convert"),
  create_account: z
    .boolean()
    .optional()
    .default(true)
    .describe("Create a new account during conversion"),
  create_contact: z
    .boolean()
    .optional()
    .default(true)
    .describe("Create a new contact during conversion"),
  create_opportunity: z
    .boolean()
    .optional()
    .default(false)
    .describe("Create a new opportunity during conversion"),
  opportunity_name: z
    .string()
    .optional()
    .describe("Name for the new opportunity (required if creating one)"),
  opportunity_amount: z
    .string()
    .optional()
    .describe("Potential amount for the opportunity"),
});

const GetLeadStatusOptionsSchema = z.object({});

const GetLeadSourceOptionsSchema = z.object({});

const LEAD_SPECIFIC_TOOLS: Tool[] = [
  {
    name: "create_lead",
    description: `Create a new lead in SuiteCRM with the provided information. 
    Use this when you need to add a new potential customer or business opportunity to the system.
    Example: Creating a lead for someone who filled out a contact form with fields like:
    {
      "first_name": "John",
      "last_name": "Smith",
      "email": "john.smith@example.com",
      "company": "Acme Corp",
      "lead_source": "Web Form"
    }`,
    inputSchema: createToolSchema(CreateLeadSchema),
  },
  {
    name: "search_leads",
    description: `Search for leads matching specific criteria. 
    Useful for finding existing leads based on name, email, company, status, or creation date.
    Supports partial matching and multiple filter criteria.
    Example: Search for all leads from a specific company created in the last month:
    {
      "search_term": "Acme Corp",
      "created_after": "2024-02-01",
      "status": "New"
    }`,
    inputSchema: createToolSchema(SearchLeadsSchema),
  },
  {
    name: "update_lead_status",
    description: `Update the status of a lead in the sales pipeline. 
    Use this to track the lead's progress through the sales process.
    Common status values include: "New", "Assigned", "In Process", "Converted", "Dead".
    Example: Mark a lead as qualified with notes:
    {
      "lead_id": "12345",
      "status": "Qualified",
      "description": "Customer showed strong interest in premium package"
    }`,
    inputSchema: createToolSchema(UpdateLeadStatusSchema),
  },
  {
    name: "assign_lead",
    description: `Assign a lead to a specific user for follow-up. 
    Available users:
    - Laurent Therond (user_id: 1)
    - Nixon Goche (user_id: 27400e5c-545e-478a-bd04-67cb3e4f282f)
    - Marina Goche (user_id: 35e41def-1b98-93bd-2488-656e42a819f3)
    Example: Assign a lead to Laurent with notification:
    {
      "lead_id": "12345",
      "user_id": "1",
      "send_notification": true
    }`,
    inputSchema: createToolSchema(AssignLeadSchema),
  },
  {
    name: "convert_lead",
    description: `Convert a qualified lead into account, contact, and/or opportunity records.
    Use this when a lead has progressed to become a genuine business opportunity.
    You can choose which records to create during conversion.
    Example: Convert lead to account and contact with opportunity:
    {
      "lead_id": "12345",
      "create_account": true,
      "create_contact": true,
      "create_opportunity": true,
      "opportunity_name": "Premium Package Deal",
      "opportunity_amount": "50000"
    }`,
    inputSchema: createToolSchema(ConvertLeadSchema),
  },
  {
    name: "get_lead_status_options",
    description: `Retrieve the list of valid status options for leads in the system.
    Use this to verify valid status values before updating a lead's status.
    Returns an array of possible status values that can be used with update_lead_status.`,
    inputSchema: createToolSchema(GetLeadStatusOptionsSchema),
  },
  {
    name: "get_lead_source_options",
    description: `Retrieve the list of valid lead source options in the system.
    Use this to verify valid lead source values when creating or updating leads.
    Returns an array of possible lead source values like "Web", "Phone", "Trade Show", etc.`,
    inputSchema: createToolSchema(GetLeadSourceOptionsSchema),
  },
];

const CreateContactSchema = z.object({
  first_name: z.string().describe("First name of the contact"),
  last_name: z.string().describe("Last name of the contact"),
  title: z.string().optional().describe("Job title"),
  account_id: z.string().optional().describe("ID of the related account"),
  account_name: z
    .string()
    .optional()
    .describe("Name of the related account (if account_id not provided)"),
  email: z.string().optional().describe("Primary email address"),
  phone_work: z.string().optional().describe("Work phone number"),
  phone_mobile: z.string().optional().describe("Mobile phone number"),
  description: z
    .string()
    .optional()
    .describe("Additional notes about the contact"),
  primary_address_street: z.string().optional().describe("Street address"),
  primary_address_city: z.string().optional().describe("City"),
  primary_address_state: z.string().optional().describe("State/province"),
  primary_address_postalcode: z.string().optional().describe("Postal/zip code"),
  primary_address_country: z.string().optional().describe("Country"),
  assigned_user_id: z
    .string()
    .optional()
    .describe("ID of the user to assign this contact to"),
});

const SearchContactsSchema = z.object({
  search_term: z
    .string()
    .optional()
    .describe("Text to search for in contact name, email, or account name"),
  account_id: z.string().optional().describe("Filter by related account ID"),
  assigned_user_id: z.string().optional().describe("Filter by assigned user"),
  created_after: z
    .string()
    .optional()
    .describe("Filter contacts created after this date (YYYY-MM-DD)"),
  created_before: z
    .string()
    .optional()
    .describe("Filter contacts created before this date (YYYY-MM-DD)"),
  limit: z
    .number()
    .optional()
    .default(20)
    .describe("Maximum number of results to return"),
  offset: z
    .number()
    .optional()
    .default(0)
    .describe("Starting offset for pagination"),
});

const UpdateContactSchema = z.object({
  contact_id: z.string().describe("ID of the contact to update"),
  first_name: z.string().optional().describe("First name of the contact"),
  last_name: z.string().optional().describe("Last name of the contact"),
  title: z.string().optional().describe("Job title"),
  email: z.string().optional().describe("Primary email address"),
  phone_work: z.string().optional().describe("Work phone number"),
  phone_mobile: z.string().optional().describe("Mobile phone number"),
  description: z
    .string()
    .optional()
    .describe("Additional notes about the contact"),
  primary_address_street: z.string().optional().describe("Street address"),
  primary_address_city: z.string().optional().describe("City"),
  primary_address_state: z.string().optional().describe("State/province"),
  primary_address_postalcode: z.string().optional().describe("Postal/zip code"),
  primary_address_country: z.string().optional().describe("Country"),
});

const AssignContactSchema = z.object({
  contact_id: z.string().describe("ID of the contact to assign"),
  user_id: z.string().describe("ID of the user to assign the contact to"),
  send_notification: z
    .boolean()
    .optional()
    .default(true)
    .describe("Whether to send notification to the user"),
});

const LinkContactToAccountSchema = z.object({
  contact_id: z.string().describe("ID of the contact to link"),
  account_id: z.string().describe("ID of the account to link to the contact"),
});

export class SuiteCRMLeadsClient {
  private client: SuiteCRMClient;

  constructor(client: SuiteCRMClient) {
    this.client = client;
  }

  async createLead(leadData: z.infer<typeof CreateLeadSchema>): Promise<any> {
    const attributes: Record<string, any> = {
      first_name: leadData.first_name,
      last_name: leadData.last_name,
      status: leadData.status || "New",
      lead_source: leadData.lead_source,
      title: leadData.title,
      phone_work: leadData.phone_work,
      phone_mobile: leadData.phone_mobile,
      description: leadData.description,
    };

    if (leadData.company) {
      attributes.account_name = leadData.company;
    }

    if (leadData.email) {
      attributes.email1 = leadData.email;
    }

    const relationships: Record<string, any> = {};
    if (leadData.assigned_user_id) {
      relationships.assigned_user = {
        data: {
          type: "Users",
          id: leadData.assigned_user_id,
        },
      };
    }

    return this.client.setEntry("Leads", attributes, relationships);
  }

  async searchLeads(criteria: z.infer<typeof SearchLeadsSchema>): Promise<any> {
    const filters: Record<string, any> = {};

    if (criteria.search_term) {
      filters.operator = "or";
      const likeSearchTerm = `%${criteria.search_term}%`;
      filters.first_name = { like: likeSearchTerm };
      filters.last_name = { like: likeSearchTerm };
      filters.account_name = { like: likeSearchTerm };
    }

    if (criteria.status) {
      filters.status = { eq: criteria.status };
    }

    if (criteria.lead_source) {
      filters.lead_source = { eq: criteria.lead_source };
    }

    if (criteria.assigned_user_id) {
      filters.assigned_user_id = { eq: criteria.assigned_user_id };
    }

    if (criteria.created_after || criteria.created_before) {
      filters.date_entered = {};
      if (criteria.created_after) {
        filters.date_entered.gt = criteria.created_after;
      }
      if (criteria.created_before) {
        filters.date_entered.lt = criteria.created_before;
      }
    }

    const sort = "-date_entered";
    const pageSize = criteria.limit || 20;
    const page = criteria.offset
      ? Math.floor(criteria.offset / pageSize) + 1
      : 1;

    const response = await this.client.getEntryList(
      "Leads",
      filters,
      sort,
      page,
      pageSize,
      ["first_name", "last_name", "account_name"]
    );

    if (criteria.search_term) {
      const searchTermLower = criteria.search_term.toLowerCase();
      const filteredData = [];

      for (const lead of response.data) {
        const leadId = lead.id;

        const emails = await this.client.fetchRelatedFieldValues(
          "Leads",
          leadId,
          "email_addresses",
          "email_address"
        );

        if (
          lead.attributes.first_name.toLowerCase().includes(searchTermLower) ||
          lead.attributes.last_name.toLowerCase().includes(searchTermLower) ||
          lead.attributes.account_name
            .toLowerCase()
            .includes(searchTermLower) ||
          emails.some((email: string) => email.includes(searchTermLower))
        ) {
          filteredData.push(lead);
        }
      }

      response.data = filteredData;
    }

    return response;
  }

  async updateLeadStatus(
    lead_id: string,
    status: string,
    description?: string
  ): Promise<any> {
    const attributes: Record<string, any> = {
      status: status,
    };

    if (description) {
      attributes.description = description;
    }

    return this.client.updateEntry("Leads", lead_id, attributes);
  }

  async assignLead(
    lead_id: string,
    user_id: string,
    send_notification: boolean = true
  ): Promise<any> {
    return this.client.updateEntry("Leads", lead_id, {
      assigned_user_id: user_id,
    });
  }

  async convertLead(options: z.infer<typeof ConvertLeadSchema>): Promise<any> {
    // Retrieve the lead to get its data.
    const leadResponse = await this.client.getEntry("Leads", options.lead_id);
    if (!leadResponse.data || !leadResponse.data.attributes) {
      throw new Error("Lead not found");
    }
    const leadData = leadResponse.data.attributes;
    const results: any = { lead_id: options.lead_id };

    // 1. Create a new Account if requested.
    if (options.create_account) {
      const accountAttributes = sanitizeAttributes({
        name:
          leadData.account_name ||
          `${leadData.first_name} ${leadData.last_name} - Account`,
        phone_office: leadData.phone_work,
        website: leadData.website,
        description: leadData.description,
      });
      const accountResponse = await this.client.setEntry(
        "Accounts",
        accountAttributes
      );
      if (accountResponse.data && accountResponse.data.id) {
        results.account_id = accountResponse.data.id;
      }
    }

    // 2. Create a new Contact if requested.
    if (options.create_contact) {
      const contactAttributes = sanitizeAttributes({
        first_name: leadData.first_name,
        last_name: leadData.last_name,
        title: leadData.title,
        email1: leadData.email1,
        phone_work: leadData.phone_work,
        phone_mobile: leadData.phone_mobile,
        description: leadData.description,
      });
      const contactResponse = await this.client.setEntry(
        "Contacts",
        contactAttributes
      );
      if (contactResponse.data && contactResponse.data.id) {
        results.contact_id = contactResponse.data.id;
      }
    }

    // 3. Create a new Opportunity if requested (code omitted for brevity).
    if (options.create_opportunity && options.opportunity_name) {
      const opportunityAttributes = {
        name: options.opportunity_name,
        amount: options.opportunity_amount || "",
        sales_stage: "Prospecting",
        lead_source: leadData.lead_source,
        description: leadData.description,
      };
      const opportunityResponse = await this.client.setEntry(
        "Opportunities",
        opportunityAttributes
      );
      if (opportunityResponse.data && opportunityResponse.data.id) {
        results.opportunity_id = opportunityResponse.data.id;
      }
    }

    // 5. Update the Lead status to "Converted".
    await this.client.updateEntry("Leads", options.lead_id, {
      status: "Converted",
    });

    return results;
  }

  async getLeadStatusOptions(): Promise<string[]> {
    return this.client.getFieldOptions("Leads", "status");
  }

  async getLeadSourceOptions(): Promise<string[]> {
    return this.client.getFieldOptions("Leads", "lead_source");
  }

  async duplicateLead(lead_id: string): Promise<any> {
    // Retrieve the existing lead data
    const originalResponse = await this.client.getEntry("Leads", lead_id);
    if (!originalResponse || !originalResponse.data) {
      throw new Error(`Lead with id ${lead_id} not found`);
    }
    // Clone the lead's attributes
    const originalAttributes = sanitizeAttributes(
      originalResponse.data.attributes
    );
    // Create a new lead record with the cloned attributes
    const duplicateResponse = await this.client.setEntry(
      "Leads",
      originalAttributes
    );
    return duplicateResponse;
  }

  async mergeLeads(
    primaryLeadId: string,
    duplicateLeadIds: string[]
  ): Promise<any> {
    // Retrieve primary lead details
    const primaryResponse = await this.client.getEntry("Leads", primaryLeadId);
    if (!primaryResponse || !primaryResponse.data) {
      throw new Error(`Primary lead with id ${primaryLeadId} not found`);
    }
    let primaryAttributes = { ...primaryResponse.data.attributes };

    // Merge attributes from each duplicate lead into the primary
    for (const dupId of duplicateLeadIds) {
      const dupResponse = await this.client.getEntry("Leads", dupId);
      if (!dupResponse || !dupResponse.data) {
        console.warn(`Duplicate lead with id ${dupId} not found, skipping.`);
        continue;
      }
      const dupAttributes = dupResponse.data.attributes;
      for (const key of Object.keys(dupAttributes)) {
        if (
          !primaryAttributes[key] ||
          primaryAttributes[key].toString().trim() === ""
        ) {
          primaryAttributes[key] = dupAttributes[key];
        }
      }
    }

    // Update the primary lead with merged attributes
    const sanitizedAttributes = sanitizeAttributes(primaryAttributes);
    const updatedPrimary = await this.client.updateEntry(
      "Leads",
      primaryLeadId,
      sanitizedAttributes
    );

    // Delete duplicate leads after merging
    for (const dupId of duplicateLeadIds) {
      try {
        await this.deleteLead(dupId);
      } catch (error) {
        if (error instanceof Error && error.message.includes("not found")) {
          // Ignore deletion error if duplicate lead is not found
        } else {
          console.error(`Error deleting duplicate lead ${dupId}:`, error);
        }
      }
    }

    return {
      mergedLead: updatedPrimary,
      mergedDuplicateIds: duplicateLeadIds,
    };
  }

  async deleteLead(lead_id: string): Promise<any> {
    return this.client.deleteEntry("Leads", lead_id);
  }
}

export const suiteCRMLeadsClient = new SuiteCRMLeadsClient(suiteCRMClient);

export class SuiteCRMContactsClient {
  private client: SuiteCRMClient;

  constructor(client: SuiteCRMClient) {
    this.client = client;
  }

  async createContact(
    contactData: z.infer<typeof CreateContactSchema>
  ): Promise<any> {
    const attributes: Record<string, any> = {
      first_name: contactData.first_name,
      last_name: contactData.last_name,
      title: contactData.title,
      phone_work: contactData.phone_work,
      phone_mobile: contactData.phone_mobile,
      description: contactData.description,
      primary_address_street: contactData.primary_address_street,
      primary_address_city: contactData.primary_address_city,
      primary_address_state: contactData.primary_address_state,
      primary_address_postalcode: contactData.primary_address_postalcode,
      primary_address_country: contactData.primary_address_country,
    };

    if (contactData.account_name && !contactData.account_id) {
      attributes.account_name = contactData.account_name;
    }

    if (contactData.email) {
      attributes.email1 = contactData.email;
    }

    const relationships: Record<string, any> = {};

    if (contactData.assigned_user_id) {
      relationships.assigned_user = {
        data: {
          type: "Users",
          id: contactData.assigned_user_id,
        },
      };
    }

    if (contactData.account_id) {
      relationships.account = {
        data: {
          type: "Accounts",
          id: contactData.account_id,
        },
      };
    }

    return this.client.setEntry("Contacts", attributes, relationships);
  }

  async searchContacts(
    criteria: z.infer<typeof SearchContactsSchema>
  ): Promise<any> {
    const filters: Record<string, any> = {};

    if (criteria.search_term) {
      filters.operator = "or";
      const likeSearchTerm = `%${criteria.search_term}%`;
      filters.first_name = { like: likeSearchTerm };
      filters.last_name = { like: likeSearchTerm };
    }

    if (criteria.account_id) {
      filters.account_id = { eq: criteria.account_id };
    }

    if (criteria.assigned_user_id) {
      filters.assigned_user_id = { eq: criteria.assigned_user_id };
    }

    if (criteria.created_after || criteria.created_before) {
      filters.date_entered = {};
      if (criteria.created_after) {
        filters.date_entered.gt = criteria.created_after;
      }
      if (criteria.created_before) {
        filters.date_entered.lt = criteria.created_before;
      }
    }

    const sort = "-date_entered";
    const pageSize = criteria.limit || 20;
    const page = criteria.offset
      ? Math.floor(criteria.offset / pageSize) + 1
      : 1;

    const response = await this.client.getEntryList(
      "Contacts",
      filters,
      sort,
      page,
      pageSize,
      ["first_name", "last_name"]
    );

    if (criteria.search_term) {
      const searchTermLower = criteria.search_term.toLowerCase();
      const filteredData = [];

      for (const contact of response.data) {
        const contactId = contact.id;

        const emails = await this.client.fetchRelatedFieldValues(
          "Contacts",
          contactId,
          "email_addresses",
          "email_address"
        );

        const accountNames = await this.client.fetchRelatedFieldValues(
          "Contacts",
          contactId,
          "accounts",
          "name"
        );

        if (
          contact.attributes.first_name
            .toLowerCase()
            .includes(searchTermLower) ||
          contact.attributes.last_name
            .toLowerCase()
            .includes(searchTermLower) ||
          emails.some((email: string) => email.includes(searchTermLower)) ||
          accountNames.some((name: string) => name.includes(searchTermLower))
        ) {
          filteredData.push(contact);
        }
      }

      response.data = filteredData;
    }

    return response;
  }

  async updateContact(
    updateData: z.infer<typeof UpdateContactSchema>
  ): Promise<any> {
    const attributes: Record<string, any> = {};

    if (updateData.first_name !== undefined)
      attributes.first_name = updateData.first_name;
    if (updateData.last_name !== undefined)
      attributes.last_name = updateData.last_name;
    if (updateData.title !== undefined) attributes.title = updateData.title;
    if (updateData.phone_work !== undefined)
      attributes.phone_work = updateData.phone_work;
    if (updateData.phone_mobile !== undefined)
      attributes.phone_mobile = updateData.phone_mobile;
    if (updateData.description !== undefined)
      attributes.description = updateData.description;
    if (updateData.primary_address_street !== undefined)
      attributes.primary_address_street = updateData.primary_address_street;
    if (updateData.primary_address_city !== undefined)
      attributes.primary_address_city = updateData.primary_address_city;
    if (updateData.primary_address_state !== undefined)
      attributes.primary_address_state = updateData.primary_address_state;
    if (updateData.primary_address_postalcode !== undefined)
      attributes.primary_address_postalcode =
        updateData.primary_address_postalcode;
    if (updateData.primary_address_country !== undefined)
      attributes.primary_address_country = updateData.primary_address_country;

    if (updateData.email !== undefined) {
      attributes.email1 = updateData.email;
    }

    return this.client.updateEntry(
      "Contacts",
      updateData.contact_id,
      attributes
    );
  }

  async assignContact(contactId: string, userId: string): Promise<void> {
    await this.client.updateEntry("Contacts", contactId, {
      assigned_user_id: userId,
    });
  }

  async linkContactToAccount(
    contact_id: string,
    account_id: string
  ): Promise<any> {
    const relationships: Record<string, any> = {};
    relationships.contacts = {
      data: {
        type: "Contacts",
        id: contact_id,
      },
    };
    return this.client.updateEntry("Accounts", account_id, {}, relationships);
  }

  async getContactById(contact_id: string): Promise<any> {
    return this.client.getEntry("Contacts", contact_id);
  }

  async deleteContact(contact_id: string): Promise<any> {
    return this.client.deleteEntry("Contacts", contact_id);
  }

  async duplicateContact(contact_id: string): Promise<any> {
    const originalResponse = await this.getContactById(contact_id);
    if (!originalResponse || !originalResponse.data) {
      throw new Error(`Contact with id ${contact_id} not found`);
    }
    // Clone the contact's attributes
    const originalAttributes = sanitizeAttributes(
      originalResponse.data.attributes
    );
    // Create a new contact record with the cloned attributes
    const duplicateResponse = await this.client.setEntry(
      "Contacts",
      originalAttributes
    );
    return duplicateResponse;
  }

  async mergeContacts(
    primaryContactId: string,
    duplicateContactIds: string[]
  ): Promise<any> {
    // Retrieve primary contact details
    const primaryResponse = await this.client.getEntry(
      "Contacts",
      primaryContactId
    );
    if (!primaryResponse || !primaryResponse.data) {
      throw new Error(`Primary contact with id ${primaryContactId} not found`);
    }
    let primaryAttributes = { ...primaryResponse.data.attributes };

    // Merge attributes from each duplicate contact into the primary
    for (const dupId of duplicateContactIds) {
      const dupResponse = await this.client.getEntry("Contacts", dupId);
      if (!dupResponse || !dupResponse.data) {
        console.warn(`Duplicate contact with id ${dupId} not found, skipping.`);
        continue;
      }
      const dupAttributes = dupResponse.data.attributes;
      for (const key of Object.keys(dupAttributes)) {
        if (
          !primaryAttributes[key] ||
          primaryAttributes[key].toString().trim() === ""
        ) {
          primaryAttributes[key] = dupAttributes[key];
        }
      }
    }
    const sanitizedAttributes = sanitizeAttributes(primaryAttributes);
    const updatedPrimary = await this.client.updateEntry(
      "Contacts",
      primaryContactId,
      sanitizedAttributes
    );
    for (const dupId of duplicateContactIds) {
      try {
        await this.deleteContact(dupId);
      } catch (error) {
        console.error(`Error deleting duplicate contact ${dupId}:`, error);
      }
    }
    return {
      mergedContact: updatedPrimary,
      mergedDuplicateIds: duplicateContactIds,
    };
  }

  async viewContactHistory(contact_id: string): Promise<any> {
    // Define the list of relationship fields representing historical interactions
    const relationshipFields = [
      "calls",
      "meetings",
      "emails",
      "cases",
      "notes",
      "tasks",
    ];
    const history: Record<string, any> = {};

    // Fetch each relationship data and store it into the history object
    for (const field of relationshipFields) {
      try {
        const response = await this.client.getRelationships(
          "Contacts",
          contact_id,
          field,
          1,
          50
        );
        history[field] = response.data;
      } catch (error) {
        console.error(
          `Error fetching ${field} for contact ${contact_id}:`,
          error
        );
      }
    }

    return history;
  }
}

const suiteCRMContactsClient = new SuiteCRMContactsClient(suiteCRMClient);

const CONTACT_SPECIFIC_TOOLS: Tool[] = [
  {
    name: "create_contact",
    description: `Create a new contact record in SuiteCRM.
    Use this for adding new contacts who are confirmed customers or business relationships.
    Can be linked to an account during creation.
    Example: Create a new contact with company association:
    {
      "first_name": "Jane",
      "last_name": "Doe",
      "email": "jane.doe@acme.com",
      "phone_work": "555-0123",
      "account_name": "Acme Corp"
    }`,
    inputSchema: createToolSchema(CreateContactSchema),
  },
  {
    name: "search_contacts",
    description: `Search for contacts using various criteria.
    Supports searching by name, email, account, or creation date.
    Results can be filtered and sorted.
    Example: Find recent contacts from a specific company:
    {
      "search_term": "Acme",
      "created_after": "2024-01-01",
      "limit": 10
    }`,
    inputSchema: createToolSchema(SearchContactsSchema),
  },
  {
    name: "update_contact",
    description: `Update an existing contact's information.
    Use this to modify any contact details including personal info, 
    contact details, and address information.
    Example: Update contact's job title and phone:
    {
      "contact_id": "12345",
      "title": "Senior Manager",
      "phone_work": "555-0123"
    }`,
    inputSchema: createToolSchema(UpdateContactSchema),
  },
  {
    name: "assign_contact",
    description: `Assign a contact to a specific user for management.
    Available users:
    - Laurent Therond (user_id: 1)
    - Nixon Goche (user_id: 27400e5c-545e-478a-bd04-67cb3e4f282f)
    - Marina Goche (user_id: 35e41def-1b98-93bd-2488-656e42a819f3)
    Example: Assign contact to Nixon with notification:
    {
      "contact_id": "12345",
      "user_id": "27400e5c-545e-478a-bd04-67cb3e4f282f",
      "send_notification": true
    }`,
    inputSchema: createToolSchema(AssignContactSchema),
  },
  {
    name: "link_contact_to_account",
    description: `Create a relationship between a contact and an account.
    Use this to associate a contact with their company or organization.
    This is important for maintaining proper business relationship hierarchies.
    Example: Link a contact to their company account:
    {
      "contact_id": "12345",
      "account_id": "67890"
    }`,
    inputSchema: createToolSchema(LinkContactToAccountSchema),
  },
  {
    name: "get_contact_by_id",
    description: `Retrieve detailed information about a specific contact by their ID.
    Returns all available fields for the contact including relationships.
    Use this when you need complete information about a contact.
    Example: { "id": "12345" }`,
    inputSchema: createToolSchema(
      GetEntrySchema.pick({ id: true }).extend({
        module_name: z.literal("Contacts").optional().default("Contacts"),
      })
    ),
  },
  {
    name: "delete_contact",
    description: `Permanently remove a contact record from the system.
    Use with caution as this action cannot be undone.
    Should only be used for duplicate or invalid contacts.
    Example: { "id": "12345" }`,
    inputSchema: createToolSchema(
      DeleteEntrySchema.pick({ id: true }).extend({
        module_name: z.literal("Contacts").optional().default("Contacts"),
      })
    ),
  },
  {
    name: "duplicate_contact",
    description: `Create a copy of an existing contact with all their basic information.
    Useful when creating multiple contacts with similar details.
    Relationships are not duplicated.
    Example: { "id": "12345" }`,
    inputSchema: createToolSchema(
      DeleteEntrySchema.pick({ id: true }).extend({
        module_name: z.literal("Contacts").optional().default("Contacts"),
      })
    ),
  },
];


// ─── OPPORTUNITIES ───────────────────────────────────────────────────────────

const CreateOpportunitySchema = z.object({
  name: z.string().describe("Opportunity name"),
  account_id: z.string().optional().describe("Related account ID"),
  account_name: z.string().optional().describe("Related account name"),
  amount: z.string().optional().describe("Expected revenue amount"),
  close_date: z.string().optional().describe("Expected close date (YYYY-MM-DD)"),
  sales_stage: z.string().optional().describe("Sales stage e.g. Prospecting, Qualification, Proposal, Closed Won, Closed Lost"),
  probability: z.string().optional().describe("Probability of closing (0-100)"),
  lead_source: z.string().optional().describe("Lead source"),
  assigned_user_id: z.string().optional(),
  description: z.string().optional(),
});

const SearchOpportunitiesSchema = z.object({
  search_term: z.string().optional().describe("Search in name or description"),
  account_name: z.string().optional().describe("Filter by account name"),
  sales_stage: z.string().optional().describe("Filter by sales stage"),
  assigned_user_id: z.string().optional().describe("Filter by assigned user"),
  created_after: z.string().optional().describe("Filter by creation date (YYYY-MM-DD)"),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateOpportunitySchema = z.object({
  opportunity_id: z.string().describe("ID of the opportunity to update"),
  name: z.string().optional(),
  amount: z.string().optional(),
  close_date: z.string().optional(),
  sales_stage: z.string().optional(),
  probability: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const GetOpportunitySchema = z.object({
  opportunity_id: z.string().describe("ID of the opportunity"),
});

const OPPORTUNITY_TOOLS: Tool[] = [
  {
    name: "create_opportunity",
    description: "Create a new opportunity in SuiteCRM.",
    inputSchema: createToolSchema(CreateOpportunitySchema),
  },
  {
    name: "search_opportunities",
    description: "Search for opportunities by name, account, stage, or date.",
    inputSchema: createToolSchema(SearchOpportunitiesSchema),
  },
  {
    name: "update_opportunity",
    description: "Update an existing opportunity (stage, amount, close date, etc.).",
    inputSchema: createToolSchema(UpdateOpportunitySchema),
  },
  {
    name: "get_opportunity",
    description: "Get full details of an opportunity by its ID.",
    inputSchema: createToolSchema(GetOpportunitySchema),
  },
];

// ─── ACCOUNTS ────────────────────────────────────────────────────────────────

const CreateAccountSchema = z.object({
  name: z.string().describe("Account/company name"),
  phone_office: z.string().optional().describe("Office phone number"),
  website: z.string().optional().describe("Website URL"),
  email: z.string().optional().describe("Primary email"),
  billing_address_street: z.string().optional(),
  billing_address_city: z.string().optional(),
  billing_address_state: z.string().optional(),
  billing_address_postalcode: z.string().optional(),
  billing_address_country: z.string().optional(),
  industry: z.string().optional().describe("Industry e.g. Technology, Finance, Healthcare"),
  account_type: z.string().optional().describe("Type e.g. Customer, Partner, Prospect"),
  assigned_user_id: z.string().optional(),
  description: z.string().optional(),
});

const SearchAccountsSchema = z.object({
  search_term: z.string().optional().describe("Search by name, email or phone"),
  industry: z.string().optional(),
  account_type: z.string().optional(),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateAccountSchema = z.object({
  account_id: z.string().describe("ID of the account to update"),
  name: z.string().optional(),
  phone_office: z.string().optional(),
  website: z.string().optional(),
  industry: z.string().optional(),
  account_type: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const GetAccountSchema = z.object({
  account_id: z.string().describe("ID of the account"),
});

const ACCOUNT_TOOLS: Tool[] = [
  {
    name: "create_account",
    description: "Create a new account (company) in SuiteCRM.",
    inputSchema: createToolSchema(CreateAccountSchema),
  },
  {
    name: "search_accounts",
    description: "Search for accounts by name, industry, or type.",
    inputSchema: createToolSchema(SearchAccountsSchema),
  },
  {
    name: "update_account",
    description: "Update an existing account.",
    inputSchema: createToolSchema(UpdateAccountSchema),
  },
  {
    name: "get_account",
    description: "Get full details of an account by its ID.",
    inputSchema: createToolSchema(GetAccountSchema),
  },
];

// ─── QUOTES ──────────────────────────────────────────────────────────────────

const CreateQuoteSchema = z.object({
  name: z.string().describe("Quote name/title"),
  opportunity_id: z.string().optional().describe("Related opportunity ID"),
  account_id: z.string().optional().describe("Related account ID"),
  quote_stage: z.string().optional().describe("Stage: Draft, Delivered, On Hold, Confirmed, Closed Accepted, Closed Lost"),
  valid_until: z.string().optional().describe("Expiry date (YYYY-MM-DD)"),
  assigned_user_id: z.string().optional(),
  description: z.string().optional(),
  billing_address_street: z.string().optional(),
  billing_address_city: z.string().optional(),
  billing_address_country: z.string().optional(),
});

const SearchQuotesSchema = z.object({
  search_term: z.string().optional().describe("Search by name"),
  quote_stage: z.string().optional(),
  account_id: z.string().optional(),
  opportunity_id: z.string().optional(),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateQuoteSchema = z.object({
  quote_id: z.string().describe("ID of the quote to update"),
  name: z.string().optional(),
  quote_stage: z.string().optional(),
  valid_until: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const GetQuoteSchema = z.object({
  quote_id: z.string().describe("ID of the quote"),
});

const QUOTE_TOOLS: Tool[] = [
  {
    name: "create_quote",
    description: "Create a new quote in SuiteCRM.",
    inputSchema: createToolSchema(CreateQuoteSchema),
  },
  {
    name: "search_quotes",
    description: "Search for quotes by name, stage, or related account/opportunity.",
    inputSchema: createToolSchema(SearchQuotesSchema),
  },
  {
    name: "update_quote",
    description: "Update an existing quote (stage, expiry, description).",
    inputSchema: createToolSchema(UpdateQuoteSchema),
  },
  {
    name: "get_quote",
    description: "Get full details of a quote by its ID.",
    inputSchema: createToolSchema(GetQuoteSchema),
  },
];

// ─── MEETINGS ────────────────────────────────────────────────────────────────

const CreateMeetingSchema = z.object({
  name: z.string().describe("Meeting subject/title"),
  date_start: z.string().describe("Start datetime (YYYY-MM-DD HH:MM:SS)"),
  duration_hours: z.number().optional().default(1),
  duration_minutes: z.number().optional().default(0),
  location: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
  status: z.string().optional().describe("Planned, Held, Not Held"),
});

const SearchMeetingsSchema = z.object({
  search_term: z.string().optional().describe("Search by subject"),
  status: z.string().optional(),
  date_from: z.string().optional().describe("Filter from date (YYYY-MM-DD)"),
  date_to: z.string().optional().describe("Filter to date (YYYY-MM-DD)"),
  assigned_user_id: z.string().optional(),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateMeetingSchema = z.object({
  meeting_id: z.string().describe("ID of the meeting to update"),
  name: z.string().optional(),
  date_start: z.string().optional(),
  duration_hours: z.number().optional(),
  location: z.string().optional(),
  status: z.string().optional(),
  description: z.string().optional(),
});

const MEETING_TOOLS: Tool[] = [
  {
    name: "create_meeting",
    description: "Schedule a new meeting in SuiteCRM calendar.",
    inputSchema: createToolSchema(CreateMeetingSchema),
  },
  {
    name: "search_meetings",
    description: "Search for meetings by subject, status, or date range.",
    inputSchema: createToolSchema(SearchMeetingsSchema),
  },
  {
    name: "update_meeting",
    description: "Update an existing meeting (time, location, status).",
    inputSchema: createToolSchema(UpdateMeetingSchema),
  },
];

// ─── CALLS ───────────────────────────────────────────────────────────────────

const CreateCallSchema = z.object({
  name: z.string().describe("Call subject"),
  date_start: z.string().describe("Call datetime (YYYY-MM-DD HH:MM:SS)"),
  duration_hours: z.number().optional().default(0),
  duration_minutes: z.number().optional().default(15),
  direction: z.string().optional().describe("Inbound or Outbound"),
  status: z.string().optional().describe("Planned, Held, Not Held"),
  description: z.string().optional().describe("Call notes"),
  assigned_user_id: z.string().optional(),
});

const SearchCallsSchema = z.object({
  search_term: z.string().optional(),
  status: z.string().optional(),
  direction: z.string().optional(),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
  assigned_user_id: z.string().optional(),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const CALL_TOOLS: Tool[] = [
  {
    name: "create_call",
    description: "Log or schedule a call in SuiteCRM.",
    inputSchema: createToolSchema(CreateCallSchema),
  },
  {
    name: "search_calls",
    description: "Search for calls by subject, status, direction, or date.",
    inputSchema: createToolSchema(SearchCallsSchema),
  },
];

// ─── TASKS ───────────────────────────────────────────────────────────────────

const CreateTaskSchema = z.object({
  name: z.string().describe("Task subject"),
  date_due: z.string().optional().describe("Due date (YYYY-MM-DD)"),
  status: z.string().optional().describe("Not Started, In Progress, Completed, Pending Input, Deferred"),
  priority: z.string().optional().describe("High, Medium, Low"),
  assigned_user_id: z.string().optional(),
  contact_id: z.string().optional().describe("Related contact ID"),
  parent_type: z.string().optional().describe("Related module e.g. Opportunities, Accounts"),
  parent_id: z.string().optional().describe("Related record ID"),
  description: z.string().optional(),
});

const SearchTasksSchema = z.object({
  search_term: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  assigned_user_id: z.string().optional(),
  due_before: z.string().optional().describe("Filter tasks due before (YYYY-MM-DD)"),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateTaskSchema = z.object({
  task_id: z.string().describe("ID of the task to update"),
  name: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  date_due: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const TASK_TOOLS: Tool[] = [
  {
    name: "create_task",
    description: "Create a follow-up task in SuiteCRM.",
    inputSchema: createToolSchema(CreateTaskSchema),
  },
  {
    name: "search_tasks",
    description: "Search for tasks by subject, status, priority, or due date.",
    inputSchema: createToolSchema(SearchTasksSchema),
  },
  {
    name: "update_task",
    description: "Update a task (status, priority, due date).",
    inputSchema: createToolSchema(UpdateTaskSchema),
  },
];

// ─── CASES ───────────────────────────────────────────────────────────────────

const CreateCaseSchema = z.object({
  name: z.string().describe("Case subject/title"),
  account_id: z.string().optional().describe("Related account ID"),
  status: z.string().optional().describe("New, Assigned, In Review, Pending Input, Closed, Rejected"),
  priority: z.string().optional().describe("P1, P2, P3, P4, P5 or High, Medium, Low"),
  type: z.string().optional().describe("e.g. User, Administration, Product"),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const SearchCasesSchema = z.object({
  search_term: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  account_id: z.string().optional(),
  assigned_user_id: z.string().optional(),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const UpdateCaseSchema = z.object({
  case_id: z.string().describe("ID of the case to update"),
  name: z.string().optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const CASE_TOOLS: Tool[] = [
  {
    name: "create_case",
    description: "Create a support case in SuiteCRM.",
    inputSchema: createToolSchema(CreateCaseSchema),
  },
  {
    name: "search_cases",
    description: "Search for support cases by subject, status, priority, or account.",
    inputSchema: createToolSchema(SearchCasesSchema),
  },
  {
    name: "update_case",
    description: "Update a case status, priority, or description.",
    inputSchema: createToolSchema(UpdateCaseSchema),
  },
];

// ─── PRODUCTS ────────────────────────────────────────────────────────────────

const SearchProductsSchema = z.object({
  search_term: z.string().optional().describe("Search by product name"),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const GetProductSchema = z.object({
  product_id: z.string().describe("ID of the product catalog item"),
});

const PRODUCT_TOOLS: Tool[] = [
  {
    name: "search_products",
    description: "Search the product catalog in SuiteCRM.",
    inputSchema: createToolSchema(SearchProductsSchema),
  },
  {
    name: "get_product",
    description: "Get full details of a product from the catalog.",
    inputSchema: createToolSchema(GetProductSchema),
  },
];

// ─── INVOICES ────────────────────────────────────────────────────────────────

const SearchInvoicesSchema = z.object({
  search_term: z.string().optional().describe("Search by invoice name/number"),
  account_id: z.string().optional(),
  invoice_status: z.string().optional().describe("Draft, Sent, Paid, Past Due"),
  page: z.number().optional().default(1),
  page_size: z.number().optional().default(20),
});

const GetInvoiceSchema = z.object({
  invoice_id: z.string().describe("ID of the invoice"),
});

const UpdateInvoiceSchema = z.object({
  invoice_id: z.string().describe("ID of the invoice to update"),
  invoice_status: z.string().optional(),
  description: z.string().optional(),
  assigned_user_id: z.string().optional(),
});

const INVOICE_TOOLS: Tool[] = [
  {
    name: "search_invoices",
    description: "Search for invoices by name, account, or status.",
    inputSchema: createToolSchema(SearchInvoicesSchema),
  },
  {
    name: "get_invoice",
    description: "Get full details of an invoice by its ID.",
    inputSchema: createToolSchema(GetInvoiceSchema),
  },
  {
    name: "update_invoice",
    description: "Update an invoice status or description.",
    inputSchema: createToolSchema(UpdateInvoiceSchema),
  },
];

const TOOLS: Tool[] = [...LEAD_SPECIFIC_TOOLS, ...CONTACT_SPECIFIC_TOOLS, ...OPPORTUNITY_TOOLS, ...ACCOUNT_TOOLS, ...QUOTE_TOOLS, ...MEETING_TOOLS, ...CALL_TOOLS, ...TASK_TOOLS, ...CASE_TOOLS, ...PRODUCT_TOOLS, ...INVOICE_TOOLS];

function createMcpServer() {
const server = new Server(
  {
    name: "suitecrm-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args } = request.params;

    if (!args) {
      throw new Error("No arguments provided");
    }

    switch (name) {
      case "get_available_modules": {
        const response = await suiteCRMClient.getAvailableModules();
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_entry_list": {
        const parsed = GetEntryListSchema.parse(args);
        const response = await suiteCRMClient.getEntryList(
          parsed.module_name,
          parsed.filter || {},
          parsed.sort || "",
          parsed.page || 1,
          parsed.page_size || 20,
          parsed.fields || []
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_entry": {
        const parsed = GetEntrySchema.parse(args);
        const response = await suiteCRMClient.getEntry(
          parsed.module_name,
          parsed.id,
          parsed.fields || []
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "set_entry": {
        const parsed = SetEntrySchema.parse(args);
        const response = await suiteCRMClient.setEntry(
          parsed.module_name,
          parsed.attributes,
          parsed.relationships || {}
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "update_entry": {
        const parsed = UpdateEntrySchema.parse(args);
        const response = await suiteCRMClient.updateEntry(
          parsed.module_name,
          parsed.id,
          parsed.attributes,
          parsed.relationships || {}
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "delete_entry": {
        const parsed = DeleteEntrySchema.parse(args);
        const response = await suiteCRMClient.deleteEntry(
          parsed.module_name,
          parsed.id
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_relationships": {
        const parsed = GetRelationshipsSchema.parse(args);
        const response = await suiteCRMClient.getRelationships(
          parsed.module_name,
          parsed.id,
          parsed.relationship_name,
          parsed.page || 1,
          parsed.page_size || 20
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "set_relationship": {
        const parsed = SetRelationshipSchema.parse(args);

        const typedRelatedData = parsed.related_data as
          | Array<{ type: string; id: string }>
          | { type: string; id: string };
        const response = await suiteCRMClient.setRelationship(
          parsed.module_name,
          parsed.id,
          parsed.relationship_name,
          typedRelatedData
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_module_fields": {
        const parsed = GetModuleFieldsSchema.parse(args);
        const response = await suiteCRMClient.getModuleFields(
          parsed.module_name
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "create_lead": {
        const parsed = CreateLeadSchema.parse(args);
        const response = await suiteCRMLeadsClient.createLead(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "search_leads": {
        const parsed = SearchLeadsSchema.parse(args);
        const response = await suiteCRMLeadsClient.searchLeads(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "update_lead_status": {
        const parsed = UpdateLeadStatusSchema.parse(args);
        const response = await suiteCRMLeadsClient.updateLeadStatus(
          parsed.lead_id,
          parsed.status,
          parsed.description
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "assign_lead": {
        const parsed = AssignLeadSchema.parse(args);
        const response = await suiteCRMLeadsClient.assignLead(
          parsed.lead_id,
          parsed.user_id,
          parsed.send_notification
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "convert_lead": {
        const parsed = ConvertLeadSchema.parse(args);
        const response = await suiteCRMLeadsClient.convertLead(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_lead_status_options": {
        const statusOptions = await suiteCRMLeadsClient.getLeadStatusOptions();
        return {
          content: [
            { type: "text", text: JSON.stringify(statusOptions, null, 2) },
          ],
        };
      }

      case "get_lead_source_options": {
        const sourceOptions = await suiteCRMLeadsClient.getLeadSourceOptions();
        return {
          content: [
            { type: "text", text: JSON.stringify(sourceOptions, null, 2) },
          ],
        };
      }

      case "create_contact": {
        const parsed = CreateContactSchema.parse(args);
        const response = await suiteCRMContactsClient.createContact(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "search_contacts": {
        const parsed = SearchContactsSchema.parse(args);
        const response = await suiteCRMContactsClient.searchContacts(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "update_contact": {
        const parsed = UpdateContactSchema.parse(args);
        const response = await suiteCRMContactsClient.updateContact(parsed);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "assign_contact": {
        const parsed = AssignContactSchema.parse(args);
        const response = await suiteCRMContactsClient.assignContact(
          parsed.contact_id,
          parsed.user_id
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "link_contact_to_account": {
        const parsed = LinkContactToAccountSchema.parse(args);
        const response = await suiteCRMContactsClient.linkContactToAccount(
          parsed.contact_id,
          parsed.account_id
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "get_contact_by_id": {
        const parsed = GetEntrySchema.pick({ id: true })
          .extend({
            module_name: z.literal("Contacts").optional().default("Contacts"),
          })
          .parse(args);
        const response = await suiteCRMContactsClient.getContactById(parsed.id);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "delete_contact": {
        const parsed = DeleteEntrySchema.pick({ id: true })
          .extend({
            module_name: z.literal("Contacts").optional().default("Contacts"),
          })
          .parse(args);
        const response = await suiteCRMContactsClient.deleteContact(parsed.id);
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "duplicate_contact": {
        const parsed = DeleteEntrySchema.pick({ id: true })
          .extend({
            module_name: z.literal("Contacts").optional().default("Contacts"),
          })
          .parse(args);
        const response = await suiteCRMContactsClient.duplicateContact(
          parsed.id
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }

      case "view_contact_history": {
        const parsed = GetEntrySchema.pick({ id: true })
          .extend({
            module_name: z.literal("Contacts").optional().default("Contacts"),
          })
          .parse(args);
        const response = await suiteCRMContactsClient.viewContactHistory(
          parsed.id
        );
        return {
          content: [{ type: "text", text: JSON.stringify(response, null, 2) }],
        };
      }


      // ── Opportunities ──
      case "create_opportunity": {
        const p = CreateOpportunitySchema.parse(args);
        const attrs: Record<string, any> = { name: p.name };
        if (p.account_id) attrs.account_id = p.account_id;
        if (p.account_name) attrs.account_name = p.account_name;
        if (p.amount) attrs.amount = p.amount;
        if (p.close_date) attrs.date_closed = p.close_date;
        if (p.sales_stage) attrs.sales_stage = p.sales_stage;
        if (p.probability) attrs.probability = p.probability;
        if (p.lead_source) attrs.lead_source = p.lead_source;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        if (p.description) attrs.description = p.description;
        const r = await suiteCRMClient.setEntry("Opportunities", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_opportunities": {
        const p = SearchOpportunitiesSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.sales_stage) filter.sales_stage = { eq: p.sales_stage };
        if (p.assigned_user_id) filter.assigned_user_id = { eq: p.assigned_user_id };
        if (p.created_after) filter.date_entered = { gte: p.created_after };
        const r = await suiteCRMClient.getEntryList("Opportunities", filter, "-date_entered", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_opportunity": {
        const p = UpdateOpportunitySchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.amount) attrs.amount = p.amount;
        if (p.close_date) attrs.date_closed = p.close_date;
        if (p.sales_stage) attrs.sales_stage = p.sales_stage;
        if (p.probability) attrs.probability = p.probability;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("Opportunities", p.opportunity_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "get_opportunity": {
        const p = GetOpportunitySchema.parse(args);
        const r = await suiteCRMClient.getEntry("Opportunities", p.opportunity_id);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Accounts ──
      case "create_account": {
        const p = CreateAccountSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name };
        if (p.phone_office) attrs.phone_office = p.phone_office;
        if (p.website) attrs.website = p.website;
        if (p.email) attrs.email1 = p.email;
        if (p.billing_address_street) attrs.billing_address_street = p.billing_address_street;
        if (p.billing_address_city) attrs.billing_address_city = p.billing_address_city;
        if (p.billing_address_state) attrs.billing_address_state = p.billing_address_state;
        if (p.billing_address_postalcode) attrs.billing_address_postalcode = p.billing_address_postalcode;
        if (p.billing_address_country) attrs.billing_address_country = p.billing_address_country;
        if (p.industry) attrs.industry = p.industry;
        if (p.account_type) attrs.account_type = p.account_type;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        if (p.description) attrs.description = p.description;
        const r = await suiteCRMClient.setEntry("Accounts", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_accounts": {
        const p = SearchAccountsSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.industry) filter.industry = { eq: p.industry };
        if (p.account_type) filter.account_type = { eq: p.account_type };
        const r = await suiteCRMClient.getEntryList("Accounts", filter, "name", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_account": {
        const p = UpdateAccountSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.phone_office) attrs.phone_office = p.phone_office;
        if (p.website) attrs.website = p.website;
        if (p.industry) attrs.industry = p.industry;
        if (p.account_type) attrs.account_type = p.account_type;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("Accounts", p.account_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "get_account": {
        const p = GetAccountSchema.parse(args);
        const r = await suiteCRMClient.getEntry("Accounts", p.account_id);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Quotes ──
      case "create_quote": {
        const p = CreateQuoteSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name };
        if (p.opportunity_id) attrs.opportunity_id = p.opportunity_id;
        if (p.account_id) attrs.billing_account_id = p.account_id;
        if (p.quote_stage) attrs.quote_stage = p.quote_stage;
        if (p.valid_until) attrs.valid_until = p.valid_until;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        if (p.description) attrs.description = p.description;
        if (p.billing_address_street) attrs.billing_address_street = p.billing_address_street;
        if (p.billing_address_city) attrs.billing_address_city = p.billing_address_city;
        if (p.billing_address_country) attrs.billing_address_country = p.billing_address_country;
        const r = await suiteCRMClient.setEntry("AOS_Quotes", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_quotes": {
        const p = SearchQuotesSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.quote_stage) filter.quote_stage = { eq: p.quote_stage };
        if (p.account_id) filter.billing_account_id = { eq: p.account_id };
        if (p.opportunity_id) filter.opportunity_id = { eq: p.opportunity_id };
        const r = await suiteCRMClient.getEntryList("AOS_Quotes", filter, "-date_entered", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_quote": {
        const p = UpdateQuoteSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.quote_stage) attrs.quote_stage = p.quote_stage;
        if (p.valid_until) attrs.valid_until = p.valid_until;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("AOS_Quotes", p.quote_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "get_quote": {
        const p = GetQuoteSchema.parse(args);
        const r = await suiteCRMClient.getEntry("AOS_Quotes", p.quote_id);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Meetings ──
      case "create_meeting": {
        const p = CreateMeetingSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name, date_start: p.date_start };
        if (p.duration_hours !== undefined) attrs.duration_hours = String(p.duration_hours);
        if (p.duration_minutes !== undefined) attrs.duration_minutes = String(p.duration_minutes);
        if (p.location) attrs.location = p.location;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        if (p.status) attrs.status = p.status;
        const r = await suiteCRMClient.setEntry("Meetings", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_meetings": {
        const p = SearchMeetingsSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.status) filter.status = { eq: p.status };
        if (p.assigned_user_id) filter.assigned_user_id = { eq: p.assigned_user_id };
        if (p.date_from) filter.date_start = { gte: p.date_from };
        const r = await suiteCRMClient.getEntryList("Meetings", filter, "date_start", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_meeting": {
        const p = UpdateMeetingSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.date_start) attrs.date_start = p.date_start;
        if (p.duration_hours !== undefined) attrs.duration_hours = String(p.duration_hours);
        if (p.location) attrs.location = p.location;
        if (p.status) attrs.status = p.status;
        if (p.description) attrs.description = p.description;
        const r = await suiteCRMClient.updateEntry("Meetings", p.meeting_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Calls ──
      case "create_call": {
        const p = CreateCallSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name, date_start: p.date_start };
        if (p.duration_hours !== undefined) attrs.duration_hours = String(p.duration_hours);
        if (p.duration_minutes !== undefined) attrs.duration_minutes = String(p.duration_minutes);
        if (p.direction) attrs.direction = p.direction;
        if (p.status) attrs.status = p.status;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.setEntry("Calls", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_calls": {
        const p = SearchCallsSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.status) filter.status = { eq: p.status };
        if (p.direction) filter.direction = { eq: p.direction };
        if (p.assigned_user_id) filter.assigned_user_id = { eq: p.assigned_user_id };
        if (p.date_from) filter.date_start = { gte: p.date_from };
        const r = await suiteCRMClient.getEntryList("Calls", filter, "-date_start", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Tasks ──
      case "create_task": {
        const p = CreateTaskSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name };
        if (p.date_due) attrs.date_due = p.date_due;
        if (p.status) attrs.status = p.status;
        if (p.priority) attrs.priority = p.priority;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        if (p.contact_id) attrs.contact_id = p.contact_id;
        if (p.parent_type) attrs.parent_type = p.parent_type;
        if (p.parent_id) attrs.parent_id = p.parent_id;
        if (p.description) attrs.description = p.description;
        const r = await suiteCRMClient.setEntry("Tasks", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_tasks": {
        const p = SearchTasksSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.status) filter.status = { eq: p.status };
        if (p.priority) filter.priority = { eq: p.priority };
        if (p.assigned_user_id) filter.assigned_user_id = { eq: p.assigned_user_id };
        if (p.due_before) filter.date_due = { lte: p.due_before };
        const r = await suiteCRMClient.getEntryList("Tasks", filter, "date_due", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_task": {
        const p = UpdateTaskSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.status) attrs.status = p.status;
        if (p.priority) attrs.priority = p.priority;
        if (p.date_due) attrs.date_due = p.date_due;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("Tasks", p.task_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Cases ──
      case "create_case": {
        const p = CreateCaseSchema.parse(args);
        const attrs: Record<string, any> = { name: p.name };
        if (p.account_id) attrs.account_id = p.account_id;
        if (p.status) attrs.status = p.status;
        if (p.priority) attrs.priority = p.priority;
        if (p.type) attrs.type = p.type;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.setEntry("Cases", attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "search_cases": {
        const p = SearchCasesSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.status) filter.status = { eq: p.status };
        if (p.priority) filter.priority = { eq: p.priority };
        if (p.account_id) filter.account_id = { eq: p.account_id };
        if (p.assigned_user_id) filter.assigned_user_id = { eq: p.assigned_user_id };
        const r = await suiteCRMClient.getEntryList("Cases", filter, "-date_entered", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_case": {
        const p = UpdateCaseSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.name) attrs.name = p.name;
        if (p.status) attrs.status = p.status;
        if (p.priority) attrs.priority = p.priority;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("Cases", p.case_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Products ──
      case "search_products": {
        const p = SearchProductsSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        const r = await suiteCRMClient.getEntryList("AOS_Products_Quotes", filter, "name", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "get_product": {
        const p = GetProductSchema.parse(args);
        const r = await suiteCRMClient.getEntry("AOS_Products_Quotes", p.product_id);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      // ── Invoices ──
      case "search_invoices": {
        const p = SearchInvoicesSchema.parse(args);
        const filter: Record<string, any> = {};
        if (p.search_term) filter.name = { like: `%${p.search_term}%` };
        if (p.account_id) filter.billing_account_id = { eq: p.account_id };
        if (p.invoice_status) filter.invoice_status = { eq: p.invoice_status };
        const r = await suiteCRMClient.getEntryList("AOS_Invoices", filter, "-date_entered", p.page, p.page_size);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "get_invoice": {
        const p = GetInvoiceSchema.parse(args);
        const r = await suiteCRMClient.getEntry("AOS_Invoices", p.invoice_id);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }
      case "update_invoice": {
        const p = UpdateInvoiceSchema.parse(args);
        const attrs: Record<string, any> = {};
        if (p.invoice_status) attrs.invoice_status = p.invoice_status;
        if (p.description) attrs.description = p.description;
        if (p.assigned_user_id) attrs.assigned_user_id = p.assigned_user_id;
        const r = await suiteCRMClient.updateEntry("AOS_Invoices", p.invoice_id, attrs);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      const errorMessage = `Invalid arguments: ${error.errors
        .map((e) => `${e.path.join(".")}: ${e.message}`)
        .join(", ")}`;
      logToFile(errorMessage);
      return {
        content: [{ type: "text", text: errorMessage }],
        isError: true,
      };
    }

    const errorMessage = `Error: ${
      error instanceof Error ? error.message : String(error)
    }`;
    logToFile(`${errorMessage}\n${error instanceof Error ? error.stack : ""}`);
    return {
      content: [{ type: "text", text: errorMessage }],
      isError: true,
    };
  }
});



  return server;
}

async function runServer() {
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : null;

  if (port) {
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());

    app.all('/mcp', async (req: any, res: any) => {
      const mcpServer = createMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    app.listen(port, () => {
      logToFile('SuiteCRM MCP Streamable HTTP server started on port ' + port);
    });
  } else {
    // Stdio mode (default): used when launched by an MCP host via subprocess
    try {
      const stdioServer = createMcpServer();
      const transport = new StdioServerTransport();
      await stdioServer.connect(transport);
      logToFile("SuiteCRM MCP Server started successfully");
    } catch (error) {
      logToFile(
        `Fatal error running server: ${
          error instanceof Error ? error.stack : String(error)
        }`
      );
      process.exit(1);
    }
  }
}

runServer().catch((error) => {
  logToFile(
    `Fatal error running server: ${
      error instanceof Error ? error.stack : String(error)
    }`
  );
  process.exit(1);
});
