package demo;

import ai.confiqure.Confiqure;
import org.springframework.web.bind.annotation.*;

/** FLOW: answers a WhatsApp user who is not yet a regular user. */
@Confiqure.Tool
@Confiqure.TemporaryUserChatTool
@RestController
@RequestMapping("/api/tools/visitor")
public class VisitorTool {
    /** The plans a visitor can take. */
    @PostMapping("/plans")
    public PlanList plans(@RequestBody PlanQuery q) { return null; }
}
