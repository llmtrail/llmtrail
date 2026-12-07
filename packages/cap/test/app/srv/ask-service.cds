service AskService {
  action ask(question : String) returns String;
  action askStream(question : String) returns String;
}
