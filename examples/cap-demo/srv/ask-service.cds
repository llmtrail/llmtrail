service AskService {
  /** One completion. */
  action ask(question : String, model : String) returns String;
  /** Streamed completion, concatenated. */
  action askStream(question : String, model : String) returns String;
}
