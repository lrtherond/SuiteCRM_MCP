#!/usr/bin/env node
import { SuiteCRMClient } from "./index.js";

const SUITECRM_URL =
  process.env.SUITECRM_URL || "";
const SUITECRM_USERNAME = process.env.SUITECRM_USERNAME || "MCP-API-User";
const SUITECRM_PASSWORD =
  process.env.SUITECRM_PASSWORD || "";
const SUITECRM_CLIENT_ID =
  process.env.SUITECRM_CLIENT_ID || "";
const SUITECRM_CLIENT_SECRET =
  process.env.SUITECRM_CLIENT_SECRET || "";

// Create an instance of SuiteCRMClient using environment variables
const client = new SuiteCRMClient(
  SUITECRM_URL,
  SUITECRM_USERNAME,
  SUITECRM_PASSWORD,
  SUITECRM_CLIENT_ID,
  SUITECRM_CLIENT_SECRET
);

async function main(): Promise<void> {
  console.log("Starting tests for SuiteCRM MCP operations...");

  // -----------------------------
  // LEADS Workflow Test
  // -----------------------------
  const createdLeadIds: string[] = [];
  try {
    // Get available fields for Leads
    const leadFields = await client.Leads.getFields();
    console.log("Lead fields:", leadFields);

    // 1. Create a new Lead
    const newLeadData = {
      first_name: "Test",
      last_name: "Lead",
      email1: "testlead@example.com",
      phone_work: "1234567890",
    };
    const createLeadRes = await client.Leads.create(newLeadData);
    console.log("createLead response:", createLeadRes);
    const leadId: string = createLeadRes.data.id;
    createdLeadIds.push(leadId);

    // 2. Search Leads
    const searchLeadRes = await client.Leads.get({
      filters: {
        operator: "or",
        first_name: { like: "%Test%" },
        last_name: { like: "%Lead%" },
      },
      sort: "-date_entered",
      fields: ["first_name", "last_name", "email1"],
    });
    console.log("searchLeads response:", searchLeadRes);

    // 3. Update Lead
    const updateLeadRes = await client.Leads.update(leadId, {
      status: "Qualified",
      description: "Status updated during test.",
    });
    console.log("updateLead response:", updateLeadRes);

    // 4. Get all Leads (with pagination)
    const allLeads = await client.Leads.getAll(20);
    console.log("Total leads found:", allLeads.length);

    // 5. Get relationships
    const leadRelationships = await client.Leads.getRelationship(
      leadId,
      "email_addresses"
    );
    console.log("Lead relationships:", leadRelationships);
  } catch (err) {
    console.error("Error during Leads tests:", err);
  } finally {
    // Cleanup: delete all created Lead records
    for (const id of createdLeadIds) {
      try {
        await client.Leads.delete(id);
        console.log(`Deleted lead: ${id}`);
      } catch (error) {
        console.error(`Error deleting lead ${id}:`, error);
      }
    }
  }

  // -----------------------------
  // CONTACTS Workflow Test
  // -----------------------------
  const createdContactIds: string[] = [];
  let testAccountId: string | null = null;
  try {
    // Get available fields for Contacts
    const contactFields = await client.Contacts.getFields();
    console.log("Contact fields:", contactFields);

    // 1. Create a new Contact
    const newContactData = {
      first_name: "Test",
      last_name: "Contact",
      email1: "testcontact@example.com",
      phone_work: "5551234567",
    };
    const createContactRes = await client.Contacts.create(newContactData);
    console.log("createContact response:", createContactRes);
    const contactId: string = createContactRes.data.id;
    createdContactIds.push(contactId);

    // 2. Search Contacts
    const searchContactRes = await client.Contacts.get({
      filters: {
        operator: "or",
        first_name: { like: "%Test%" },
        last_name: { like: "%Contact%" },
      },
      sort: "-date_entered",
      fields: ["first_name", "last_name", "email1"],
    });
    console.log("searchContacts response:", searchContactRes);

    // 3. Update Contact
    const updateContactRes = await client.Contacts.update(contactId, {
      first_name: "UpdatedTest",
      last_name: "Contact",
    });
    console.log("updateContact response:", updateContactRes);

    // 4. Create a test Account for linking
    const accountData = { name: "Test Account For Linking" };
    const accountRes = await client.Accounts.create(accountData);
    console.log("Created test account:", accountRes);
    testAccountId = accountRes.data.id;

    // 5. Create relationship between Contact and Account
    if (testAccountId) {
      const relationshipRes = await client.Contacts.createRelationship(
        contactId,
        "Accounts",
        testAccountId
      );
      console.log("Create relationship response:", relationshipRes);
    }

    // 6. Get all Contacts (with pagination)
    const allContacts = await client.Contacts.getAll(20);
    console.log("Total contacts found:", allContacts.length);
  } catch (err) {
    console.error("Error during Contacts tests:", err);
  } finally {
    // Cleanup: delete all created Contact records
    for (const id of createdContactIds) {
      try {
        await client.Contacts.delete(id);
        console.log(`Deleted contact: ${id}`);
      } catch (error) {
        console.error(`Error deleting contact ${id}:`, error);
      }
    }
    // Cleanup test Account if it was created
    if (testAccountId) {
      try {
        await client.Accounts.delete(testAccountId);
        console.log(`Deleted test account: ${testAccountId}`);
      } catch (error) {
        console.error(`Error deleting test account ${testAccountId}:`, error);
      }
    }
  }

  console.log("Test operations completed.");
}

// Run the main test function
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Fatal error in tests:", err);
    process.exit(1);
  });
